-- One-time update for the "Serial numbers" consideration. Run once in the Supabase SQL editor; schema.sql already has it.
-- Run migrate-more-considerations.sql first.
-- Items can be tracked by serial number: each unit in stock is a unit_serials row, received with its serial number and
-- released and sold by picking serials (serial_moves ties each change to its ledger entry, so reversals put serials
-- back). Existing items are not tracked, so nothing changes until one is marked.

begin;

alter table departments drop constraint departments_considerations_check;
alter table departments add constraint departments_considerations_check
  check (considerations <@ array['expiry', 'sales', 'lots', 'restricted', 'serials']);
alter table items add column has_serials boolean not null default false;

create table unit_serials (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete restrict,
  unit_id uuid not null,
  serial text not null check (serial = upper(trim(serial)) and serial <> ''),
  state text not null default 'void' check (state in ('stock', 'sold', 'void')),
  department_id uuid references departments(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (item_id, serial),
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete restrict
);
create index unit_serials_place_idx on unit_serials (department_id, state);
alter table unit_serials enable row level security;

create table serial_moves (
  id bigint generated always as identity primary key,
  entry_id uuid not null references stock_entries(id) on delete restrict,
  serial_id uuid not null references unit_serials(id) on delete restrict,
  from_state text not null,
  from_dept uuid references departments(id) on delete restrict,
  to_state text not null,
  to_dept uuid references departments(id) on delete restrict
);
create index serial_moves_entry_idx on serial_moves (entry_id);
alter table serial_moves enable row level security;
create trigger serial_moves_no_update_delete before update or delete on serial_moves
  for each row execute function ledger_is_append_only();

drop trigger items_share_marks on items;
drop function receive_stock(uuid, text, text, text, text, text, boolean, numeric, text, boolean, numeric, text, text, uuid, boolean, date, text);

create or replace function serial_move(p_entry uuid, p_serial uuid, p_state text, p_dept uuid) returns void language plpgsql as $$
declare
  s unit_serials;
begin
  select * into s from unit_serials where id = p_serial for update;
  insert into serial_moves (entry_id, serial_id, from_state, from_dept, to_state, to_dept)
    values (p_entry, p_serial, s.state, s.department_id, p_state, p_dept);
  update unit_serials set state = p_state, department_id = p_dept where id = p_serial;
end $$;

create or replace function check_not_serial(p_item_id uuid) returns void language plpgsql as $$
begin
  if (select has_serials from items where id = p_item_id) and coalesce(current_setting('app.serial_path', true), '') <> 'on' then
    raise exception '% is tracked by serial number: choose its serial numbers instead.', (select name from items where id = p_item_id);
  end if;
end $$;

create or replace function item_guards_serials() returns trigger language plpgsql as $$
begin
  if new.has_serials is distinct from old.has_serials and exists (select 1 from stock_balances where item_id = new.id and quantity > 0) then
    raise exception 'Serial tracking can''t change while % has stock. Empty it first.', new.name;
  end if;
  return new;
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
    new.has_serials := v_mate.has_serials;
  end if;
  return new;
end $$;

create or replace function item_shares_marks() returns trigger language plpgsql as $$
begin
  if pg_trigger_depth() > 1 or (old.has_expiry = new.has_expiry and old.restricted = new.restricted and old.has_serials = new.has_serials) then return null; end if;
  update items set has_expiry = new.has_expiry, restricted = new.restricted, has_serials = new.has_serials
    where id <> new.id and lower(brand) = lower(new.brand) and lower(type) = lower(new.type);
  return null;
end $$;

create or replace function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_brand text, p_type text, p_unit text, p_decimals boolean,
  p_contains numeric, p_inner_unit text, p_inner_decimals boolean,
  p_quantity numeric, p_supplier text, p_note text, p_user uuid,
  p_has_expiry boolean default null, p_expires_on date default null, p_lot_no text default null,
  p_has_serials boolean default null, p_serials text[] default null
) returns uuid language plpgsql as $$
declare
  v_item uuid := p_item_id;
  v_expiry boolean;
  v_given text[];
  v_serial text;
  v_serial_id uuid;
  v_serial_state text;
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
  -- p_has_serials true marks the item (and its group) as tracked by serial number: refused while it has stock. A tracked
  -- item needs one distinct serial number (p_serials, stored uppercase) per unit received.
  if p_has_serials then update items set has_serials = true where id = v_item and not has_serials; end if;
  if (select has_serials from items where id = v_item) then
    v_given := array(select upper(trim(x)) from unnest(coalesce(p_serials, '{}')) x where trim(x) <> '');
    if cardinality(v_given) <> (select count(distinct x) from unnest(v_given) x) then raise exception 'A serial number is listed twice.'; end if;
    if cardinality(v_given) <> p_quantity then
      raise exception 'Enter one serial number for each unit: % units, % serial numbers.', fmt_qty(p_quantity), cardinality(v_given);
    end if;
  end if;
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
  foreach v_serial in array coalesce(v_given, '{}') loop
    select id, state into v_serial_id, v_serial_state from unit_serials where item_id = v_item and serial = v_serial;
    if v_serial_id is not null and v_serial_state <> 'void' then
      raise exception 'Serial number % is already recorded for this item.', v_serial;
    end if;
    if v_serial_id is null then
      insert into unit_serials (item_id, unit_id, serial) values (v_item, v_unit, v_serial) returning id into v_serial_id;
    else
      update unit_serials set unit_id = v_unit where id = v_serial_id;
    end if;
    perform serial_move(v_entry, v_serial_id, 'stock', null);
  end loop;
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
  perform check_not_serial(unit.item_id);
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

create or replace function release_many(p_department_id uuid, p_lines jsonb, p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_ids uuid[] := '{}';
  v_serials uuid[] := '{}';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to release.';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    if v_line ? 'serial_ids' then
      v_serials := v_serials || array(select jsonb_array_elements_text(v_line -> 'serial_ids'))::uuid[];
    else
      v_ids := v_ids || release_stock((v_line ->> 'unit_id')::uuid, (v_line ->> 'quantity')::numeric, p_department_id, p_note, p_user);
    end if;
  end loop;
  if cardinality(v_serials) > 0 then v_ids := v_ids || release_serials(p_department_id, v_serials, p_note, p_user); end if;
  return v_ids;
end $$;

create or replace function release_serials(p_department_id uuid, p_serial_ids uuid[], p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_ids uuid[] := '{}';
  v_entry uuid;
  v_unit uuid;
  v_serial uuid;
  v_bad text;
begin
  if p_serial_ids is null or cardinality(p_serial_ids) = 0 then raise exception 'Choose at least one serial number.'; end if;
  if not department_has(p_department_id, 'serials') then
    raise exception '% doesn''t track serial numbers. Turn on "Serial numbers" for it first.', (select name from departments where id = p_department_id);
  end if;
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is null) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in the central inventory (it may already be released).', v_bad; end if;
  perform set_config('app.serial_path', 'on', true);
  for v_unit in select distinct unit_id from unit_serials where id = any(p_serial_ids) loop
    v_entry := release_stock(v_unit, (select count(*) from unit_serials where id = any(p_serial_ids) and unit_id = v_unit), p_department_id, p_note, p_user);
    v_ids := v_ids || v_entry;
    for v_serial in select id from unit_serials where id = any(p_serial_ids) and unit_id = v_unit order by serial loop
      perform serial_move(v_entry, v_serial, 'stock', p_department_id);
    end loop;
  end loop;
  perform set_config('app.serial_path', '', true);
  return v_ids;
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
  perform check_not_serial(unit.item_id);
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
  return v_entry;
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
  if not department_has(p_department_id, 'sales') then
    raise exception 'This department doesn''t record sales or use. Turn on "Sales and use" for it first.';
  end if;
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_department_id) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
  if department_has(p_department_id, 'restricted') and coalesce(trim(p_note), '') = ''
     and exists (select 1 from unit_serials u join items i on i.id = u.item_id where u.id = any(p_serial_ids) and i.restricted) then
    raise exception 'Enter a reference (such as a prescription number): a restricted item is included.';
  end if;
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
  if (select has_serials from items where id = unit.item_id) then
    raise exception '% is tracked by serial number: its stock changes only with its serial numbers.', (select name from items where id = unit.item_id);
  end if;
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

create or replace function delete_item(p_item_id uuid) returns void language plpgsql as $$
declare
  v_entries uuid[];
begin
  if not exists (select 1 from items where id = p_item_id) then
    raise exception 'That item no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(array_agg(distinct entry_id), '{}') into v_entries from stock_lines where item_id = p_item_id;
  perform set_config('app.deleting_item', 'on', true);
  delete from serial_moves where serial_id in (select id from unit_serials where item_id = p_item_id);
  delete from unit_serials where item_id = p_item_id;
  delete from stock_lines where entry_id = any(v_entries);
  delete from stock_entries where id = any(v_entries) and reverses is not null;  -- reversals first: they point at originals
  delete from stock_entries where id = any(v_entries);
  delete from stock_balances where item_id = p_item_id;
  delete from items where id = p_item_id;  -- its units go with it (on delete cascade)
  perform set_config('app.deleting_item', '', true);
end $$;

create trigger items_share_marks after update of has_expiry, restricted, has_serials on items
  for each row execute function item_shares_marks();

create trigger items_zguard_serials before update of has_serials, brand, type on items
  for each row execute function item_guards_serials();

commit;
