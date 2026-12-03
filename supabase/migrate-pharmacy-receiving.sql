-- Pharmacy's Receiving tab: stock released from central, customer returns and count surpluses wait in Receiving (held)
-- until the department accepts them with their batches (expiry date, lot), so nothing undated reaches the shelf. Opt-in
-- through the new 'receiving' consideration, switched on for Pharmacy. Run once in the Supabase SQL editor; schema.sql
-- already has it.
-- 1. Adds stock_lines.held and stock_balances.held (part of the batch key), the 'receiving' consideration and the
--    'accept' entry kind.
-- 2. take_stock (every sale, use, opening, count and release) skips held stock; releases, returns and count surpluses
--    at a 'receiving' department come in held; accept_stock takes them out of Receiving.
-- 3. Pharmacy's stock with no expiry date moves into Receiving, to be dated once.

begin;

alter table departments drop constraint departments_considerations_check;
alter table departments add constraint departments_considerations_check
  check (considerations <@ array['expiry', 'lots', 'restricted', 'serials', 'receiving']);
update departments set considerations = considerations || '{receiving}' where code = 'pharmacy' and not 'receiving' = any(considerations);

alter table stock_entries drop constraint stock_entries_kind_check;
alter table stock_entries add constraint stock_entries_kind_check
  check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust', 'return', 'date', 'accept'));
alter table stock_entries drop constraint stock_entries_department_check;
alter table stock_entries add constraint stock_entries_department_check
  check (kind not in ('open', 'sale', 'use', 'return', 'accept') or department_id is not null);

alter table stock_lines add column held boolean not null default false;
alter table stock_balances add column held boolean not null default false;
alter table stock_balances drop constraint stock_balances_department_id_unit_id_expires_on_lot_no_key;
alter table stock_balances add constraint stock_balances_department_id_unit_id_expires_on_lot_no_held_key
  unique nulls not distinct (department_id, unit_id, expires_on, lot_no, held);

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
    where department_id is not distinct from new.department_id and unit_id = new.unit_id and expires_on is not distinct from new.expires_on and lot_no is not distinct from new.lot_no and held = new.held
    for update;
  if coalesce(v_current, 0) + new.quantity < 0 then
    raise exception 'Not enough stock%: only % % of % at %.',
      case when new.held then ' in Receiving' else '' end, fmt_qty(coalesce(v_current, 0)), unit.name, (select name from items where id = new.item_id),
      coalesce((select name from departments where id = new.department_id), 'the central inventory');
  end if;
  -- Not an upsert: Postgres checks quantity >= 0 on the row an upsert proposes, so every decrease would fail.
  if v_current is null then
    insert into stock_balances (department_id, item_id, unit_id, quantity, expires_on, lot_no, held) values (new.department_id, new.item_id, new.unit_id, new.quantity, new.expires_on, new.lot_no, new.held);
  else
    update stock_balances set quantity = quantity + new.quantity
      where department_id is not distinct from new.department_id and unit_id = new.unit_id and expires_on is not distinct from new.expires_on and lot_no is not distinct from new.lot_no and held = new.held;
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
    where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and s.quantity > 0 and not s.held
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
      where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and not s.held;
    raise exception 'Not enough stock: only % % of % at %.',
      fmt_qty(v_have), (select name from item_units where id = p_unit_id),
      (select i.name from item_units u join items i on i.id = u.item_id where u.id = p_unit_id),
      coalesce((select name from departments where id = p_dept), 'the central inventory');
  end if;
end $$;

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
  -- Earliest expiry first: a release spanning batches has a pair of lines per batch. A department with 'receiving' gets
  -- it held in Receiving until it accepts it.
  for b in select * from take_stock(null, unit.id, p_quantity) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no, held) values
      (v_entry, unit.item_id, unit.id, null, -b.batch_qty, b.batch_expires, b.batch_lot, false),
      (v_entry, unit.item_id, unit.id, p_department_id, b.batch_qty, b.batch_expires, b.batch_lot, department_has(p_department_id, 'receiving'));
  end loop;
  return v_entry;
end $$;

create or replace function reverse_entry(p_entry_id uuid, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  original stock_entries;
  v_entry uuid;
  m serial_moves;
  s unit_serials;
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
  -- Serials go back where the entry took them from, if they are still where it put them.
  for m in select * from serial_moves where entry_id = original.id order by id loop
    select * into s from unit_serials where id = m.serial_id;
    if s.state is distinct from m.to_state or s.department_id is distinct from m.to_dept then
      raise exception 'Serial number % is no longer where this entry put it (it was moved or sold since). Reverse that first.', s.serial;
    end if;
    perform serial_move(v_entry, m.serial_id, m.from_state, m.from_dept);
  end loop;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no, held)
    select v_entry, item_id, unit_id, department_id, -quantity, expires_on, lot_no, held from stock_lines where entry_id = original.id order by id;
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
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held;
  for v_pack in
    select iu.* from item_units iu join items i on i.id = iu.item_id
    where iu.contains_unit_id = any(p_unit_ids) and iu.contains > 0 order by i.created_at, iu.created_at
  loop
    exit when v_have >= p_quantity;
    select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_pack.id and not held;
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
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = v_unit.id and not held;
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
    perform check_not_serial(v_unit.item_id);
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

create or replace function record_return(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_note text, p_user uuid, p_at timestamptz default null)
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
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, held)
    values (v_entry, v_unit.item_id, v_unit.id, p_department_id, p_quantity, v_unit.price, department_has(p_department_id, 'receiving'));
  return v_entry;
end $$;

create or replace function set_expiry(p_department_id uuid, p_unit_id uuid, p_from_expires date, p_from_lot text, p_quantity numeric,
  p_expires_on date, p_lot_no text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_lot text := case when department_has(p_department_id, 'lots') then nullif(upper(trim(p_lot_no)), '') else p_from_lot end;
  v_have numeric;
  v_entry uuid;
begin
  if not department_has(p_department_id, 'expiry') then raise exception 'This department doesn''t track expiry dates.'; end if;
  if p_expires_on is null then raise exception 'Enter the expiry date.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if p_expires_on = p_from_expires and v_lot is not distinct from p_from_lot then
    raise exception 'That stock already has this expiry date. Nothing to change.';
  end if;
  perform 1 from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on is not distinct from p_from_expires and lot_no is not distinct from p_from_lot and not held
    for update;
  select coalesce(sum(quantity), 0) into v_have from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on is not distinct from p_from_expires and lot_no is not distinct from p_from_lot and not held;
  if p_quantity > v_have then
    raise exception 'Only % % of that stock here. Refresh the page and try again.', fmt_qty(v_have), unit.name;
  end if;
  insert into stock_entries (kind, department_id, created_by) values ('date', p_department_id, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no) values
    (v_entry, unit.item_id, unit.id, p_department_id, -p_quantity, p_from_expires, p_from_lot),
    (v_entry, unit.item_id, unit.id, p_department_id, p_quantity, p_expires_on, v_lot);
  return v_entry;
end $$;

create or replace function accept_stock(p_department_id uuid, p_unit_id uuid, p_batches jsonb, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_lots boolean := department_has(p_department_id, 'lots');
  v_batch jsonb;
  v_qty numeric;
  v_total numeric := 0;
  v_have numeric;
  v_left numeric;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if not department_has(p_department_id, 'receiving') then raise exception 'This department doesn''t receive stock through Receiving.'; end if;
  if jsonb_typeof(p_batches) is distinct from 'array' or jsonb_array_length(p_batches) = 0 then raise exception 'Add at least one batch.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  for v_batch in select value from jsonb_array_elements(p_batches) loop
    v_qty := (v_batch ->> 'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Enter a quantity above 0 on every batch.'; end if;
    if department_has(p_department_id, 'expiry') and v_batch ->> 'expires_on' is null and not coalesce((v_batch ->> 'no_expiry')::boolean, false) then
      raise exception 'Enter the expiry date of every batch, or tick "Doesn''t expire".';
    end if;
    v_total := v_total + v_qty;
  end loop;
  perform 1 from stock_balances where department_id = p_department_id and unit_id = p_unit_id and held for update;
  select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = p_unit_id and held;
  if v_total > v_have then
    raise exception 'Only % % of % are waiting in Receiving. Refresh the page and try again.', fmt_qty(v_have), unit.name, (select name from items where id = unit.item_id);
  end if;
  insert into stock_entries (kind, department_id, created_by) values ('accept', p_department_id, p_user) returning id into v_entry;
  v_left := v_total;
  for b in select expires_on, lot_no, quantity from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and held and quantity > 0
    order by expires_on nulls last, lot_no nulls last, id
  loop
    exit when v_left <= 0;
    v_take := least(b.quantity, v_left);
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no, held)
      values (v_entry, unit.item_id, unit.id, p_department_id, -v_take, b.expires_on, b.lot_no, true);
    v_left := v_left - v_take;
  end loop;
  for v_batch in select value from jsonb_array_elements(p_batches) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, unit.item_id, unit.id, p_department_id, (v_batch ->> 'quantity')::numeric,
        case when not coalesce((v_batch ->> 'no_expiry')::boolean, false) then (v_batch ->> 'expires_on')::date end,
        case when v_lots then nullif(upper(trim(v_batch ->> 'lot_no')), '') end);
  end loop;
  return v_entry;
end $$;

create or replace function count_department_stock(p_department_id uuid, p_unit_ids uuid[], p_counted numeric, p_reason text, p_user uuid)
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
  perform 1 from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held for update;
  select coalesce(sum(quantity), 0) into v_current from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held;
  if p_counted = v_current then
    raise exception 'The count matches the % % on record. Nothing to change.', fmt_qty(v_current), v_first.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('adjust', p_department_id, trim(p_reason), p_user) returning id into v_entry;
  if p_counted > v_current then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, held)
      values (v_entry, v_first.item_id, v_first.id, p_department_id, p_counted - v_current, department_has(p_department_id, 'receiving'));
  else
    v_left := v_current - p_counted;
    for i in 1..array_length(p_unit_ids, 1) loop
      exit when v_left <= 0;
      select * into v_unit from item_units where id = p_unit_ids[i];
      select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_unit.id and not held;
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

-- Stock already at a 'receiving' department with no expiry date waits in Receiving, to be dated once: one entry per
-- department, shown in its History as a count with this note.
do $$
declare
  d record;
  s record;
  v_entry uuid;
begin
  for d in select id from departments where 'receiving' = any(considerations) loop
    v_entry := null;
    for s in select * from stock_balances where department_id = d.id and expires_on is null and not held and quantity > 0 order by id loop
      if v_entry is null then
        insert into stock_entries (kind, department_id, note) values ('adjust', d.id, 'Moved to Receiving to set its expiry date') returning id into v_entry;
      end if;
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, lot_no, held) values
        (v_entry, s.item_id, s.unit_id, d.id, -s.quantity, s.lot_no, false),
        (v_entry, s.item_id, s.unit_id, d.id, s.quantity, s.lot_no, true);
    end loop;
  end loop;
end $$;

commit;
