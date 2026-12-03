-- Adds the Pharmacy module (client/src/modules/pharmacy) and its customer queue. Run once in the Supabase SQL editor;
-- schema.sql already has it.
-- 1. Seeds the Pharmacy department with expiry dates, lot numbers and restricted items switched on.
-- 2. Restricted becomes a label only: selling or using a restricted item no longer needs a reference.
-- 3. Adds the queue (queue_tickets, issue_ticket, call_next_ticket) and Settings' queue_wait_minutes.

begin;

insert into departments (name, code, considerations) values ('Pharmacy', 'pharmacy', '{expiry,lots,restricted}');

alter table settings
  add column queue_wait_minutes integer not null default 15 check (queue_wait_minutes between 1 and 240);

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
  perform check_not_serial(unit.item_id);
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

create or replace function record_sale_serials(p_department_id uuid, p_serial_ids uuid[], p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_unit item_units;
  v_bad text;
  b record;
  v_serial uuid;
  v_count numeric;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_serial_ids is null or cardinality(p_serial_ids) = 0 then raise exception 'Choose at least one serial number.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_department_id) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  for v_unit in select * from item_units where id in (select unit_id from unit_serials where id = any(p_serial_ids)) loop
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    select count(*) into v_count from unit_serials where id = any(p_serial_ids) and unit_id = v_unit.id;
    for b in select * from take_stock(p_department_id, v_unit.id, v_count) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
  end loop;
  for v_serial in select id from unit_serials where id = any(p_serial_ids) order by serial loop
    perform serial_move(v_entry, v_serial, 'sold', p_department_id);
  end loop;
  return v_entry;
end $$;

-- Pharmacy's customer queue: staff issue numbered tickets, call the next one, and mark it done or skipped. Numbers
-- start again from 1 each day (the day in the counter's time zone). One customer is served at a time per department.
create table queue_tickets (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  day date not null,
  number integer not null check (number > 0),
  customer text, -- optional name, called out with the number
  status text not null default 'waiting' check (status in ('waiting', 'serving', 'done', 'skipped')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  called_at timestamptz,
  closed_at timestamptz,
  unique (department_id, day, number)
);
alter table queue_tickets enable row level security;

-- A new ticket: the day's next number at this department. Returns the number.
create function issue_ticket(p_department_id uuid, p_customer text, p_tz text, p_user uuid)
returns integer language plpgsql as $$
declare
  v_day date := (now() at time zone p_tz)::date;
  v_number integer;
begin
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  perform pg_advisory_xact_lock(hashtext('queue:' || p_department_id)); -- two counters never get the same number
  select coalesce(max(number), 0) + 1 into v_number from queue_tickets where department_id = p_department_id and day = v_day;
  insert into queue_tickets (department_id, day, number, customer, created_by)
    values (p_department_id, v_day, v_number, nullif(trim(p_customer), ''), p_user);
  return v_number;
end $$;

-- Call next: the ticket being served is done, and today's lowest waiting number is served. Returns its number, or null
-- when no one is waiting.
create function call_next_ticket(p_department_id uuid, p_tz text)
returns integer language plpgsql as $$
declare
  v_number integer;
begin
  perform pg_advisory_xact_lock(hashtext('queue:' || p_department_id));
  update queue_tickets set status = 'done', closed_at = now() where department_id = p_department_id and status = 'serving';
  update queue_tickets set status = 'serving', called_at = now()
    where id = (select id from queue_tickets
                where department_id = p_department_id and day = (now() at time zone p_tz)::date and status = 'waiting'
                order by number limit 1)
    returning number into v_number;
  return v_number;
end $$;
revoke execute on function issue_ticket(uuid, text, text, uuid) from public, anon, authenticated;
revoke execute on function call_next_ticket(uuid, text) from public, anon, authenticated;

commit;
