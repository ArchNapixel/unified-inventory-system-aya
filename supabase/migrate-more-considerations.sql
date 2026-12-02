-- One-time update for more department considerations: sales and use, lot numbers and restricted items. Run once in the
-- Supabase SQL editor; schema.sql already has it. Run migrate-department-considerations.sql and migrate-expiry.sql first.
-- Sell and Use now need the department's "Sales and use" consideration, so departments that had them (switched off in the
-- app) keep none until it is turned on in Edit department. Stock gets a lot number (part of the batch, with the expiry
-- date), items get a "restricted" mark, and the expiry-only group triggers become group-marks triggers.

begin;

alter table departments drop constraint departments_considerations_check;
alter table departments add constraint departments_considerations_check
  check (considerations <@ array['expiry', 'sales', 'lots', 'restricted']);
alter table items add column restricted boolean not null default false;
alter table stock_lines add column lot_no text;
alter table stock_balances add column lot_no text;
alter table stock_balances drop constraint stock_balances_department_id_unit_id_expires_on_key;
alter table stock_balances add constraint stock_balances_department_id_unit_id_expires_on_lot_no_key
  unique nulls not distinct (department_id, unit_id, expires_on, lot_no);

-- Replaced by the group-marks versions below; the others change their parameters or result, so the old ones go too.
drop trigger items_take_group_expiry on items;
drop trigger items_share_expiry on items;
drop function item_takes_group_expiry();
drop function item_shares_expiry();
drop function take_stock(uuid, uuid, numeric);
drop function receive_stock(uuid, text, text, text, text, text, boolean, numeric, text, boolean, numeric, text, text, uuid, boolean, date);

create or replace function department_has(p_dept uuid, p_key text) returns boolean language sql stable as $$
  select coalesce((select p_key = any(considerations) from departments where id = p_dept), false)
$$;

create or replace function apply_stock_line() returns trigger language plpgsql as $$
declare
  unit item_units;
  v_current numeric;
begin
  select * into unit from item_units where id = new.unit_id;
  if not unit.decimals and new.quantity <> trunc(new.quantity) then
    raise exception '% can''t be split. Enter a whole number.', unit.name;
  end if;
  select quantity into v_current from stock_balances
    where department_id is not distinct from new.department_id and unit_id = new.unit_id and expires_on is not distinct from new.expires_on and lot_no is not distinct from new.lot_no
    for update;
  if coalesce(v_current, 0) + new.quantity < 0 then
    raise exception 'Not enough stock: only % % of % at %.',
      fmt_qty(coalesce(v_current, 0)), unit.name, (select name from items where id = new.item_id),
      coalesce((select name from departments where id = new.department_id), 'the central inventory');
  end if;
  -- Not an upsert: Postgres checks quantity >= 0 on the row an upsert proposes, so every decrease would fail.
  if v_current is null then
    insert into stock_balances (department_id, item_id, unit_id, quantity, expires_on, lot_no) values (new.department_id, new.item_id, new.unit_id, new.quantity, new.expires_on, new.lot_no);
  else
    update stock_balances set quantity = quantity + new.quantity
      where department_id is not distinct from new.department_id and unit_id = new.unit_id and expires_on is not distinct from new.expires_on and lot_no is not distinct from new.lot_no;
  end if;
  return null;
end $$;

create or replace function take_stock(p_dept uuid, p_unit_id uuid, p_quantity numeric)
returns table (batch_expires date, batch_lot text, batch_qty numeric) language plpgsql as $$
declare
  b record;
  v_left numeric := p_quantity;
  v_have numeric;
begin
  for b in select s.expires_on, s.lot_no, s.quantity from stock_balances s
    where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and s.quantity > 0
    order by s.expires_on nulls last, s.lot_no nulls last, s.id
  loop
    exit when v_left <= 0;
    batch_expires := b.expires_on;
    batch_lot := b.lot_no;
    batch_qty := least(b.quantity, v_left);
    v_left := v_left - batch_qty;
    return next;
  end loop;
  if v_left > 0 then
    select coalesce(sum(s.quantity), 0) into v_have from stock_balances s
      where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id;
    raise exception 'Not enough stock: only % % of % at %.',
      fmt_qty(v_have), (select name from item_units where id = p_unit_id),
      (select i.name from item_units u join items i on i.id = u.item_id where u.id = p_unit_id),
      coalesce((select name from departments where id = p_dept), 'the central inventory');
  end if;
end $$;

create or replace function item_takes_group_marks() returns trigger language plpgsql as $$
declare
  v_mate items;
begin
  select * into v_mate from items g
    where g.id <> new.id and lower(g.brand) = lower(new.brand) and lower(g.type) = lower(new.type) limit 1;
  if found then
    new.has_expiry := v_mate.has_expiry;
    new.restricted := v_mate.restricted;
  end if;
  return new;
end $$;

create or replace function item_shares_marks() returns trigger language plpgsql as $$
begin
  if pg_trigger_depth() > 1 or (old.has_expiry = new.has_expiry and old.restricted = new.restricted) then return null; end if;
  update items set has_expiry = new.has_expiry, restricted = new.restricted
    where id <> new.id and lower(brand) = lower(new.brand) and lower(type) = lower(new.type);
  return null;
end $$;

create or replace function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_brand text, p_type text, p_unit text, p_decimals boolean,
  p_contains numeric, p_inner_unit text, p_inner_decimals boolean,
  p_quantity numeric, p_supplier text, p_note text, p_user uuid,
  p_has_expiry boolean default null, p_expires_on date default null, p_lot_no text default null
) returns uuid language plpgsql as $$
declare
  v_item uuid := p_item_id;
  v_expiry boolean;
  v_unit uuid;
  v_held uuid;
  v_inner uuid;
  v_at uuid;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if v_item is null then
    if coalesce(trim(p_brand), '') = '' or coalesce(trim(p_type), '') = '' then raise exception 'Enter the brand and type.'; end if;
    insert into items (name, product_code, brand, type, created_by) values (p_name, p_product_code, p_brand, p_type, p_user) returning id into v_item;
  end if;
  if p_has_expiry then update items set has_expiry = true where id = v_item and not has_expiry; end if;
  select has_expiry into v_expiry from items where id = v_item;
  if v_expiry and p_expires_on is null then raise exception 'Enter the expiry date.'; end if;
  select id into v_unit from item_units where item_id = v_item and lower(name) = lower(trim(p_unit));
  if v_unit is null then
    insert into item_units (item_id, name, decimals) values (v_item, trim(p_unit), p_decimals) returning id into v_unit;
  end if;
  select contains_unit_id into v_held from item_units where id = v_unit;  -- after the insert: the group may have set it

  if coalesce(trim(p_inner_unit), '') <> '' then
    if v_held is not null then
      raise exception 'What 1 % holds is already set. Ask the owner to change it in Edit item.', trim(p_unit);
    end if;
    if p_contains is null or p_contains <= 0 then
      raise exception 'Enter how many % are in 1 %.', trim(p_inner_unit), trim(p_unit);
    end if;
    if lower(trim(p_inner_unit)) = lower(trim(p_unit)) then
      raise exception 'A % can''t hold itself. Enter the smaller unit inside it.', trim(p_unit);
    end if;
    select id into v_inner from item_units where item_id = v_item and lower(name) = lower(trim(p_inner_unit));
    if v_inner is null then
      insert into item_units (item_id, name, decimals) values (v_item, trim(p_inner_unit), p_inner_decimals) returning id into v_inner;
    end if;
    -- Following the smaller unit's own contents must never lead back here (box → pcs → box).
    v_at := v_inner;
    while v_at is not null loop
      if v_at = v_unit then
        raise exception 'A % can''t hold a %: a % already holds a %.', trim(p_unit), trim(p_inner_unit), trim(p_inner_unit), trim(p_unit);
      end if;
      select contains_unit_id into v_at from item_units where id = v_at;
    end loop;
    update item_units set contains = p_contains, contains_unit_id = v_inner where id = v_unit;
  end if;

  insert into stock_entries (kind, supplier, note, created_by) values ('receive', p_supplier, p_note, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, quantity, expires_on, lot_no)
    values (v_entry, v_item, v_unit, p_quantity, case when v_expiry then p_expires_on end, nullif(upper(trim(p_lot_no)), ''));
  return v_entry;
end $$;

create or replace function release_stock(p_unit_id uuid, p_quantity numeric, p_department_id uuid, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  dept departments;
  v_missing text;
  v_entry uuid;
  b record;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  select * into dept from departments where id = p_department_id;
  if not found then raise exception 'That department no longer exists. Refresh the page and try again.'; end if;
  if not dept.active then raise exception 'That department is inactive. Choose another one.'; end if;
  v_missing := item_setup_missing(unit.item_id);
  if v_missing is not null then
    raise exception '% isn''t ready to release: set %.', (select name from items where id = unit.item_id), v_missing;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('release', p_department_id, p_note, p_user) returning id into v_entry;
  -- Earliest expiry first: a release spanning batches has a pair of lines per batch.
  for b in select * from take_stock(null, unit.id, p_quantity) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no) values
      (v_entry, unit.item_id, unit.id, null, -b.batch_qty, b.batch_expires, b.batch_lot),
      (v_entry, unit.item_id, unit.id, p_department_id, b.batch_qty, b.batch_expires, b.batch_lot);
  end loop;
  return v_entry;
end $$;

create or replace function reverse_entry(p_entry_id uuid, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  original stock_entries;
  v_entry uuid;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for reversing this entry.'; end if;
  select * into original from stock_entries where id = p_entry_id;
  if not found then raise exception 'That entry no longer exists. Refresh the page and try again.'; end if;
  if original.kind = 'reverse' then raise exception 'A reversal can''t be reversed. Record a new delivery or release instead.'; end if;
  if exists (select 1 from stock_entries where reverses = p_entry_id) then
    raise exception 'This entry has already been reversed. Refresh the page to see it.';
  end if;
  insert into stock_entries (kind, department_id, note, reverses, created_by)
    values ('reverse', original.department_id, trim(p_reason), original.id, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
    select v_entry, item_id, unit_id, department_id, -quantity, expires_on, lot_no from stock_lines where entry_id = original.id order by id;
  return v_entry;
end $$;

create or replace function open_pack(p_department_id uuid, p_unit_id uuid, p_count numeric, p_actual numeric, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  inner_unit item_units;
  v_actual numeric;
  v_entry uuid;
  b record;
  v_pieces numeric;
  v_here numeric;
begin
  if p_count is null or p_count <= 0 then raise exception 'Enter how many to open.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if unit.contains_unit_id is null then
    raise exception 'Ask the owner to set what 1 % holds and its price before opening it.', unit.name;
  end if;
  select * into inner_unit from item_units where id = unit.contains_unit_id;
  if inner_unit.price is null then
    raise exception 'Ask the owner to set the price of a % before opening this %.', inner_unit.name, unit.name;
  end if;

  v_actual := coalesce(p_actual, p_count * unit.contains);
  if v_actual < 0 then raise exception 'The count found can''t be below 0.'; end if;
  if v_actual > p_count * unit.contains then
    raise exception 'The count found can''t be more than the expected %.', fmt_qty(p_count * unit.contains);
  end if;
  if v_actual <> p_count * unit.contains and coalesce(trim(p_note), '') = '' then
    raise exception 'Add a note saying why the count differs from the expected %.', fmt_qty(p_count * unit.contains);
  end if;

  insert into stock_entries (kind, department_id, note, created_by)
    values ('open', p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  -- Packs come from the earliest-expiring batch first, and their pieces keep that batch's expiry date. A short count
  -- (p_actual) comes off the later batches.
  v_pieces := v_actual;
  for b in select * from take_stock(p_department_id, unit.id, p_count) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, unit.item_id, unit.id, p_department_id, -b.batch_qty, b.batch_expires, b.batch_lot);
    v_here := least(v_pieces, b.batch_qty * unit.contains);
    if v_here > 0 then
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
        values (v_entry, unit.item_id, inner_unit.id, p_department_id, v_here, b.batch_expires, b.batch_lot);
      v_pieces := v_pieces - v_here;
    end if;
  end loop;
  return v_entry;
end $$;

create or replace function record_sale(p_department_id uuid, p_unit_id uuid, p_quantity numeric, p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_price numeric;
  v_entry uuid;
  b record;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if not department_has(p_department_id, 'sales') then
    raise exception 'This department doesn''t record sales or use. Turn on "Sales and use" for it first.';
  end if;
  if department_has(p_department_id, 'restricted') and (select restricted from items where id = unit.item_id) and coalesce(trim(p_note), '') = '' then
    raise exception 'Enter a reference (such as a prescription number): % is a restricted item.', (select name from items where id = unit.item_id);
  end if;
  if p_kind = 'sale' then
    v_price := unit.price;
    if v_price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = unit.item_id), unit.name;
    end if;
  end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  for b in select * from take_stock(p_department_id, unit.id, p_quantity) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
      values (v_entry, unit.item_id, unit.id, p_department_id, -b.batch_qty, v_price, b.batch_expires, b.batch_lot);
  end loop;
  return v_entry;
end $$;

create or replace function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  v_have numeric;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if not department_has(p_department_id, 'sales') then
    raise exception 'This department doesn''t record sales or use. Turn on "Sales and use" for it first.';
  end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  for i in 1..coalesce(array_length(p_unit_ids, 1), 0) loop
    exit when v_left <= 0;
    select * into v_unit from item_units where id = p_unit_ids[i];
    if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = v_unit.id;
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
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
  return v_entry;
end $$;

create or replace function adjust_stock(p_unit_id uuid, p_counted numeric, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_current numeric;
  v_entry uuid;
  b record;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for the adjustment.'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the count found (0 or more).'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  perform 1 from stock_balances where department_id is null and unit_id = p_unit_id for update;
  select coalesce(sum(quantity), 0) into v_current from stock_balances where department_id is null and unit_id = p_unit_id;
  if p_counted = v_current then
    raise exception 'The count matches the % % on record. Nothing to adjust.', fmt_qty(v_current), unit.name;
  end if;
  insert into stock_entries (kind, note, created_by) values ('adjust', trim(p_reason), p_user) returning id into v_entry;
  -- More than on record: the extra has no known expiry date. Fewer: taken from the earliest-expiring batches.
  if p_counted > v_current then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
      values (v_entry, unit.item_id, unit.id, null, p_counted - v_current);
  else
    for b in select * from take_stock(null, unit.id, v_current - p_counted) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
        values (v_entry, unit.item_id, unit.id, null, -b.batch_qty, b.batch_expires, b.batch_lot);
    end loop;
  end if;
  return v_entry;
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
      -- Units of the same name at different items add up, as on the department page.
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
          where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales_value,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'use' and e.created_at >= p_since) as uses,
        (select max(created_at) from live e where e.department_id = d.id and e.kind = 'release') as last_delivery
      from departments d where d.active
    ) x), '[]')
  )
$$;

create trigger items_take_group_marks before insert or update of brand, type on items
  for each row execute function item_takes_group_marks();

create trigger items_share_marks after update of has_expiry, restricted on items
  for each row execute function item_shares_marks();

commit;
