-- Expired stock is never sold: Pharmacy's Expiry tracking tab. Run once in the Supabase SQL editor; schema.sql already
-- has it.
-- 1. take_stock gets p_fresh: skip batches whose expiry date has passed. Sales and use (record_sale_fifo) and openings
--    (open_pack) pass it at departments with the 'expiry' consideration; a sale with only expired stock left is refused
--    with "Only expired stock left: remove it in Expiry tracking."
-- 2. remove_expired: Expiry tracking's Remove expired, a 'use' of one expired batch.

begin;

-- A new parameter is a new function in Postgres: drop the old one so calls with three arguments aren't ambiguous.
drop function take_stock(uuid, uuid, numeric);

create function take_stock(p_dept uuid, p_unit_id uuid, p_quantity numeric, p_fresh boolean default false)
returns table (batch_expires date, batch_lot text, batch_qty numeric) language plpgsql as $$
declare
  b record;
  v_left numeric := p_quantity;
  v_have numeric;
  v_expired numeric;
begin
  for b in select s.expires_on, s.lot_no, s.quantity from stock_balances s
    where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and s.quantity > 0 and not s.held
      and (not p_fresh or s.expires_on is null or s.expires_on >= current_date)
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
    select coalesce(sum(s.quantity) filter (where not p_fresh or s.expires_on is null or s.expires_on >= current_date), 0),
      coalesce(sum(s.quantity) filter (where p_fresh and s.expires_on < current_date), 0)
      into v_have, v_expired from stock_balances s
      where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and not s.held;
    if v_have = 0 and v_expired > 0 then
      raise exception 'Only expired stock of % is left at %: remove it in Expiry tracking.',
        (select i.name from item_units u join items i on i.id = u.item_id where u.id = p_unit_id),
        (select name from departments where id = p_dept);
    end if;
    raise exception 'Not enough stock: only % % of % at %.',
      fmt_qty(v_have), (select name from item_units where id = p_unit_id),
      (select i.name from item_units u join items i on i.id = u.item_id where u.id = p_unit_id),
      coalesce((select name from departments where id = p_dept), 'the central inventory')
        || case when v_expired > 0 then ' that hasn''t expired (' || fmt_qty(v_expired) || ' more expired: remove it in Expiry tracking)' else '' end;
  end if;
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
  if (select has_serials from items where id = unit.item_id) then
    raise exception 'Packs of % can''t be opened: it is tracked by serial number.', (select name from items where id = unit.item_id);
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
  -- (p_actual) comes off the later batches. Expired packs stay shut at a department that tracks expiry: their pieces
  -- couldn't be sold.
  v_pieces := v_actual;
  for b in select * from take_stock(p_department_id, unit.id, p_count, department_has(p_department_id, 'expiry')) loop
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

create or replace function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid, p_at timestamptz default null)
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
  v_fresh boolean := department_has(p_department_id, 'expiry'); -- expired stock is never sold or used (take_stock)
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held and (not v_fresh or expires_on is null or expires_on >= current_date);
  for v_pack in
    select iu.* from item_units iu join items i on i.id = iu.item_id
    where iu.contains_unit_id = any(p_unit_ids) and iu.contains > 0 order by i.created_at, iu.created_at
  loop
    exit when v_have >= p_quantity;
    select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_pack.id and not held and (not v_fresh or expires_on is null or expires_on >= current_date);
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
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = v_unit.id and not held and (not v_fresh or expires_on is null or expires_on >= current_date);
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
    perform check_not_serial(v_unit.item_id);
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    for b in select * from take_stock(p_department_id, v_unit.id, v_take, v_fresh) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    -- Expired stock (loose, or in packs that open into it) is what's missing: say where it went.
    if v_fresh and exists (select 1 from stock_balances where department_id = p_department_id and not held and quantity > 0
        and expires_on < current_date and (unit_id = any(p_unit_ids) or unit_id in (select id from item_units where contains_unit_id = any(p_unit_ids)))) then
      if v_left = p_quantity then raise exception 'Only expired stock left: remove it in Expiry tracking.'; end if;
      raise exception 'Not enough stock: only % here that hasn''t expired. Remove the expired stock in Expiry tracking.', fmt_qty(p_quantity - v_left);
    end if;
    raise exception 'Not enough stock: only % here.', fmt_qty(p_quantity - v_left);
  end if;
  return v_ids || v_entry;
end $$;

create function remove_expired(p_department_id uuid, p_unit_id uuid, p_expires_on date, p_lot_no text, p_quantity numeric, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_have numeric;
  v_entry uuid;
begin
  if not department_has(p_department_id, 'expiry') then raise exception 'This department doesn''t track expiry dates.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_expires_on is null or p_expires_on > current_date then raise exception 'That stock hasn''t expired. Sell or use it instead.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  perform check_not_serial(unit.item_id);
  select quantity into v_have from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on = p_expires_on and lot_no is not distinct from p_lot_no and not held
    for update;
  if coalesce(v_have, 0) < p_quantity then
    raise exception 'Only % % of that stock here. Refresh the page and try again.', fmt_qty(coalesce(v_have, 0)), unit.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values ('use', p_department_id, 'Expired, removed from shelf', p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
    values (v_entry, unit.item_id, unit.id, p_department_id, -p_quantity, p_expires_on, p_lot_no);
  return v_entry;
end $$;

commit;
