-- One-time update: selling made easier. Run once in the Supabase SQL editor; schema.sql already has it.
-- • Pieces sell straight from unopened packs: a sale or use short of loose stock opens packs first (record_sale_fifo).
-- • Departments count their own stock (count_department_stock), as an 'adjust' entry at the department.
-- • Staff undo their own recent entries (reverse_entries, checked by the server against Settings' staff_undo_minutes).
-- • A tally can be dated back up to Settings' max_backdate_days (stock_entries.recorded_at keeps when it was typed in).
-- • Customer returns: a 'return' entry puts stock back and takes its amount off the sales.
-- • Central releases a unit once that unit has a price (item_setup_missing is gone).

begin;

-- When an entry was typed in, when it's dated earlier (a backdated tally); null = its created_at.
alter table stock_entries add column recorded_at timestamptz;
alter table stock_entries drop constraint stock_entries_kind_check;
alter table stock_entries add constraint stock_entries_kind_check
  check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust', 'return'));
alter table stock_entries drop constraint stock_entries_department_check;
alter table stock_entries add constraint stock_entries_department_check
  check (kind not in ('open', 'sale', 'use', 'return') or department_id is not null);

alter table settings
  add column staff_undo_minutes integer not null default 30 check (staff_undo_minutes between 0 and 1440),
  add column max_backdate_days integer not null default 1 check (max_backdate_days between 0 and 31);

create or replace function release_stock(p_unit_id uuid, p_quantity numeric, p_department_id uuid, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  dept departments;
  v_entry uuid;
  b record;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  select * into dept from departments where id = p_department_id;
  if not found then raise exception 'That department no longer exists. Refresh the page and try again.'; end if;
  if not dept.active then raise exception 'That department is inactive. Choose another one.'; end if;
  perform check_not_serial(unit.item_id);
  if unit.price is null then
    raise exception '% (%) has no price yet. Set it in Edit item before releasing it.', (select name from items where id = unit.item_id), unit.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('release', p_department_id, p_note, p_user) returning id into v_entry;
  for b in select * from take_stock(null, unit.id, p_quantity) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no) values
      (v_entry, unit.item_id, unit.id, null, -b.batch_qty, b.batch_expires, b.batch_lot),
      (v_entry, unit.item_id, unit.id, p_department_id, b.batch_qty, b.batch_expires, b.batch_lot);
  end loop;
  return v_entry;
end $$;

drop function item_setup_missing(uuid);
drop function record_sales_many(uuid, jsonb, text, text, uuid);
drop function record_sale_fifo(uuid, uuid[], numeric, text, text, uuid);

create function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid, p_at timestamptz default null)
returns uuid[] language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  v_pack item_units;
  v_have numeric;
  v_take numeric;
  v_ids uuid[] := '{}';
  v_entry uuid;
  b record;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids);
  for v_pack in
    select iu.* from item_units iu join items i on i.id = iu.item_id
    where iu.contains_unit_id = any(p_unit_ids) and iu.contains > 0 order by i.created_at, iu.created_at
  loop
    exit when v_have >= p_quantity;
    select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_pack.id;
    v_take := least(v_take, ceil((p_quantity - v_have) / v_pack.contains));
    continue when v_take <= 0;
    v_ids := v_ids || open_pack(p_department_id, v_pack.id, v_take, null, 'Opened for a ' || p_kind, p_user);
    v_have := v_have + v_take * v_pack.contains;
  end loop;
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  for i in 1..coalesce(array_length(p_unit_ids, 1), 0) loop
    exit when v_left <= 0;
    select * into v_unit from item_units where id = p_unit_ids[i];
    if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = v_unit.id;
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
    perform check_not_serial(v_unit.item_id);
    if department_has(p_department_id, 'restricted') and (select restricted from items where id = v_unit.item_id) and coalesce(trim(p_note), '') = '' then
      raise exception 'Enter a reference (such as a prescription number): % is a restricted item.', (select name from items where id = v_unit.item_id);
    end if;
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    for b in select * from take_stock(p_department_id, v_unit.id, v_take) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    raise exception 'Not enough stock: only % here.', fmt_qty(p_quantity - v_left);
  end if;
  return v_ids || v_entry;
end $$;

create function record_return(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_note text, p_user uuid, p_at timestamptz default null)
returns uuid language plpgsql as $$
declare
  v_unit item_units;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select * into v_unit from item_units where id = p_unit_ids[1];
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  perform check_not_serial(v_unit.item_id);
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values ('return', p_department_id, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price)
    values (v_entry, v_unit.item_id, v_unit.id, p_department_id, p_quantity, v_unit.price);
  return v_entry;
end $$;

create function record_sales_many(p_department_id uuid, p_lines jsonb, p_kind text, p_note text, p_user uuid, p_at timestamptz default null)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_units uuid[];
  v_ids uuid[] := '{}';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to the list.';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_units := array(select jsonb_array_elements_text(v_line -> 'unit_ids'))::uuid[];
    begin
      if p_kind = 'return' then
        v_ids := v_ids || record_return(p_department_id, v_units, (v_line ->> 'quantity')::numeric, p_note, p_user, p_at);
      else
        v_ids := v_ids || record_sale_fifo(p_department_id, v_units, (v_line ->> 'quantity')::numeric, p_kind, p_note, p_user, p_at);
      end if;
    exception when raise_exception then
      raise exception '%: %', coalesce((select i.brand || ' ' || i.type || ' (' || u.name || ')' from item_units u join items i on i.id = u.item_id where u.id = v_units[1]), 'A line'), sqlerrm;
    end;
  end loop;
  return v_ids;
end $$;

create function count_department_stock(p_department_id uuid, p_unit_ids uuid[], p_counted numeric, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_first item_units;
  v_unit item_units;
  v_current numeric;
  v_left numeric;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for the count.'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the count found (0 or more).'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select * into v_first from item_units where id = p_unit_ids[1];
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from item_units u join items i on i.id = u.item_id where u.id = any(p_unit_ids) and i.has_serials) then
    raise exception '% is tracked by serial number: its stock changes only with its serial numbers.', (select name from items where id = v_first.item_id);
  end if;
  perform 1 from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) for update;
  select coalesce(sum(quantity), 0) into v_current from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids);
  if p_counted = v_current then
    raise exception 'The count matches the % % on record. Nothing to change.', fmt_qty(v_current), v_first.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('adjust', p_department_id, trim(p_reason), p_user) returning id into v_entry;
  if p_counted > v_current then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
      values (v_entry, v_first.item_id, v_first.id, p_department_id, p_counted - v_current);
  else
    v_left := v_current - p_counted;
    for i in 1..array_length(p_unit_ids, 1) loop
      exit when v_left <= 0;
      select * into v_unit from item_units where id = p_unit_ids[i];
      select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_unit.id;
      v_take := least(v_take, v_left);
      continue when v_take <= 0;
      for b in select * from take_stock(p_department_id, v_unit.id, v_take) loop
        insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
          values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, b.batch_expires, b.batch_lot);
      end loop;
      v_left := v_left - v_take;
    end loop;
  end if;
  return v_entry;
end $$;

create function reverse_entries(p_ids uuid[], p_reason text, p_user uuid) returns void language plpgsql as $$
begin
  for i in reverse coalesce(array_length(p_ids, 1), 0)..1 loop
    perform reverse_entry(p_ids[i], p_reason, p_user);
  end loop;
end $$;

create or replace function dashboard(p_since timestamptz, p_low numeric, p_expiry_days integer) returns json language sql stable set search_path = public as $$
  with stock as (
    select b.department_id, lower(i.brand || '|' || i.type) as product, b.quantity, b.quantity * coalesce(u.price, 0) as value,
      i.low_stock_level as level, u.contains is null as loose, u.name as unit, b.expires_on
    from stock_balances b join items i on i.id = b.item_id join item_units u on u.id = b.unit_id
    where b.quantity > 0
  ),
  products as (
    select department_id, product,
      (array_agg(total order by loose, unit))[1] <= coalesce(min(level), p_low) as low
    from (
      select department_id, product, unit, loose, sum(quantity) as total, min(level) as level
      from stock where department_id is not null group by 1, 2, 3, 4
    ) s group by 1, 2
  ),
  live as (
    select e.* from stock_entries e
    where e.department_id is not null and e.reverses is null
      and not exists (select 1 from stock_entries r where r.reverses = e.id)
  )
  select json_build_object(
    'central_value', (select coalesce(sum(value), 0) from stock where department_id is null),
    'departments', coalesce((select json_agg(x order by x.name) from (
      select d.id, d.name, d.code,
        d.considerations,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on <= current_date + p_expiry_days) as expiring,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on < current_date) as expired,
        (select coalesce(sum(value), 0) from stock s where s.department_id = d.id) as stock_value,
        (select count(*) from products p where p.department_id = d.id) as products,
        (select count(*) from products p where p.department_id = d.id and p.low) as low,
        (select coalesce(sum(-l.quantity * l.price), 0) from live e join stock_lines l on l.entry_id = e.id and l.department_id = d.id
          where e.department_id = d.id and e.kind in ('sale', 'return') and e.created_at >= p_since) as sales_value,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'use' and e.created_at >= p_since) as uses,
        (select max(created_at) from live e where e.department_id = d.id and e.kind = 'release') as last_delivery
      from departments d where d.active
    ) x), '[]')
  )
$$;

commit;
