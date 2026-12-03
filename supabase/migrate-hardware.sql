-- The Hardware module (HARDWAREMODULEROADMAP.md) and settings per department. Run once in the Supabase SQL editor;
-- schema.sql already has it.
-- 1. department_settings: a department's own values for some Settings (empty = the global one), plus Hardware's own
--    (defect reasons, pick-up wait). The dashboard's LOW uses a department's own low stock level.
-- 2. Ledger: entry kinds 'defect' (off the shelf into Defects), 'repair' (back from Defects) and 'lot' (Hardware's lots),
--    and serial state 'defect'.
-- 3. Hardware's own tables and functions: Defects, For pick-up, lots and its sell list.
-- 4. The Hardware department, with serial numbers and its settings.

begin;

-- 1. Settings per department ------------------------------------------------------------------------------------------

create table department_settings (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null unique references departments(id) on delete cascade,
  -- Overrides of the global Settings; null = use the global value.
  low_stock_level integer check (low_stock_level between 0 and 1000000),
  max_quantity integer check (max_quantity between 1 and 1000000000),
  staff_undo_minutes integer check (staff_undo_minutes between 0 and 1440),
  max_backdate_days integer check (max_backdate_days between 0 and 31),
  -- Hardware: the reasons offered when marking stock defective (null or empty = typed freely), and the days before a
  -- pick-up still waiting gets a "Waiting long" tag.
  defect_reasons text[] check (cardinality(defect_reasons) <= 100 and array_position(defect_reasons, '') is null),
  pickup_wait_days integer check (pickup_wait_days between 1 and 365)
);
alter table department_settings enable row level security;
create trigger department_settings_audit after insert or update or delete on department_settings
  for each row execute function log_change();

-- 2. Ledger kinds and serial state ---------------------------------------------------------------------------------------

alter table stock_entries drop constraint stock_entries_kind_check;
alter table stock_entries add constraint stock_entries_kind_check
  check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust', 'return', 'date', 'accept', 'defect', 'repair', 'lot'));
alter table stock_entries drop constraint stock_entries_department_check;
alter table stock_entries add constraint stock_entries_department_check
  check (kind not in ('open', 'sale', 'use', 'return', 'accept', 'defect', 'repair', 'lot') or department_id is not null);

alter table unit_serials drop constraint unit_serials_state_check;
alter table unit_serials add constraint unit_serials_state_check check (state in ('stock', 'sold', 'void', 'defect'));

-- The dashboard's LOW: an item's own level, else its department's (department_settings), else the global one.
create or replace function dashboard(p_since timestamptz, p_prev timestamptz, p_tz text, p_low numeric, p_expiry_days integer, p_cover_days integer)
returns json language sql stable set search_path = public as $$
  with stock as (
    select b.department_id, b.item_id, lower(i.brand || '|' || i.type) as product, i.brand, i.type, b.quantity,
      b.quantity * coalesce(u.price, 0) as value, i.low_stock_level as level, u.contains is null as loose, u.name as unit, b.expires_on
    from stock_balances b join items i on i.id = b.item_id join item_units u on u.id = b.unit_id
    where b.quantity > 0
  ),
  products as (
    select department_id, product, min(brand) as brand, min(type) as type, sum(value) as value,
      (array_agg(unit order by loose, unit))[1] as unit,
      (array_agg(total order by loose, unit))[1] as quantity,
      -- Units of the same name at different items add up, as on the department page.
      (array_agg(total order by loose, unit))[1] <= coalesce(min(level), (select ds.low_stock_level from department_settings ds where ds.department_id = s.department_id), p_low) as low
    from (
      select department_id, product, min(brand) as brand, min(type) as type, unit, loose, sum(quantity) as total,
        sum(value) as value, min(level) as level
      from stock where department_id is not null group by department_id, product, unit, loose
    ) s group by 1, 2
  ),
  live as (
    select e.* from stock_entries e
    where e.department_id is not null and e.reverses is null
      and not exists (select 1 from stock_entries r where r.reverses = e.id)
  ),
  -- ponytail: days left is by value (₱ on hand ÷ ₱ sold or used per day), so units of different sizes need no conversion;
  -- a product whose units are priced very differently per piece reads a little off.
  used as (
    select e.department_id, lower(i.brand || '|' || i.type) as product, sum(-l.quantity * coalesce(l.price, u.price, 0)) as value
    from live e join stock_lines l on l.entry_id = e.id and l.department_id = e.department_id
      join items i on i.id = l.item_id join item_units u on u.id = l.unit_id
    where e.kind in ('sale', 'use', 'return') and e.created_at >= now() - make_interval(days => p_cover_days)
    group by 1, 2
  )
  select json_build_object(
    'central_value', (select coalesce(sum(value), 0) from stock where department_id is null),
    'departments', coalesce((select json_agg(x order by x.name) from (
      select d.id, d.name, d.code,
        d.considerations,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on <= business_today() + p_expiry_days) as expiring,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on < business_today()) as expired,
        (select coalesce(sum(value), 0) from stock s where s.department_id = d.id) as stock_value,
        (select count(*) from products p where p.department_id = d.id) as products,
        (select count(*) from products p where p.department_id = d.id and p.low) as low,
        (select coalesce(sum(-l.quantity * l.price), 0) from live e join stock_lines l on l.entry_id = e.id and l.department_id = d.id
          where e.department_id = d.id and e.kind in ('sale', 'return') and e.created_at >= p_since) as sales_value,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'use' and e.created_at >= p_since) as uses,
        (select max(created_at) from live e where e.department_id = d.id and e.kind = 'release') as last_delivery
      from departments d where d.active
    ) x), '[]'),
    'sales_by_day', coalesce((select json_agg(x order by x.day) from (
      select (e.created_at at time zone p_tz)::date as day, sum(-l.quantity * l.price) as value
      from live e join stock_lines l on l.entry_id = e.id and l.department_id = e.department_id
        join departments d on d.id = e.department_id and d.active
      where e.kind in ('sale', 'return') and e.created_at >= p_prev
      group by 1
    ) x), '[]'),
    'sales_by_hour', coalesce((select json_agg(x order by x.hour) from (
      select extract(hour from e.created_at at time zone p_tz)::int as hour, sum(-l.quantity * l.price) as value
      from live e join stock_lines l on l.entry_id = e.id and l.department_id = e.department_id
        join departments d on d.id = e.department_id and d.active
      where e.kind in ('sale', 'return') and e.created_at >= p_since
      group by 1
    ) x), '[]'),
    'central_waiting', coalesce((select json_agg(x order by x.received nulls first, x.name) from (
      select i.id, i.name, i.brand, i.type, i.product_code, sum(s.value) as value,
        json_agg(json_build_object('unit', s.unit, 'quantity', s.quantity) order by s.loose, s.unit) as units,
        (select max(e.created_at) from stock_entries e join stock_lines l on l.entry_id = e.id
          where l.item_id = i.id and l.department_id is null and e.kind = 'receive'
            and not exists (select 1 from stock_entries r where r.reverses = e.id)) as received
      from (
        select item_id, unit, loose, sum(quantity) as quantity, sum(value) as value
        from stock where department_id is null group by 1, 2, 3
      ) s join items i on i.id = s.item_id
      group by i.id
    ) x), '[]'),
    'running_low', coalesce((select json_agg(x order by x.days_left nulls last, x.department, x.brand, x.type) from (
      select p.department_id, d.name as department, p.brand, p.type, p.unit, p.quantity, p.value,
        coalesce(u.value, 0) as used_value,
        case when u.value > 0 then floor(p.value / (u.value / p_cover_days)) end as days_left
      from products p join departments d on d.id = p.department_id and d.active
        left join used u on u.department_id = p.department_id and u.product = p.product
      where p.low
    ) x), '[]')
  )
$$;

-- 3. Hardware -------------------------------------------------------------------------------------------------------------
-- Hardware's own tables and functions (client/src/modules/hardware, HARDWAREMODULEROADMAP.md). Stock still moves only
-- through the ledger (stock_entries + stock_lines), so History, counts and Undo stay right; these tables add what the
-- ledger can't say: why stock is in Defects and how it ended, and who has paid stock waiting for pick-up.

-- Defects: stock taken off the shelf (source 'stock') or returned broken by a customer ('return'), by a 'defect' entry
-- (entry_id: its lines are what was taken, its serial_moves the serial numbers). It ends written off, sent back to the
-- supplier, or repaired (a 'repair' entry puts the same stock back). 'undone': its defect entry was reversed.
create table hw_defects (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  entry_id uuid not null unique references stock_entries(id) on delete cascade,  -- cascade: delete_item removes its history
  source text not null check (source in ('stock', 'return')),
  reason text not null check (trim(reason) <> ''),
  status text not null default 'waiting' check (status in ('waiting', 'written_off', 'supplier', 'repaired', 'undone')),
  repair_entry_id uuid unique references stock_entries(id) on delete cascade,
  closed_note text,
  closed_by uuid references profiles(id),
  closed_at timestamptz,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  check ((status in ('waiting', 'undone')) = (closed_at is null)),
  check ((status = 'repaired') = (repair_entry_id is not null))
);
create index hw_defects_department_idx on hw_defects (department_id, status);
alter table hw_defects enable row level security;
create trigger hw_defects_audit after insert or update or delete on hw_defects
  for each row execute function log_change();

-- For pick-up: a customer paid (the sale is recorded at once) and collects later, maybe over several trips. One pick-up
-- per customer and sale list; a line per sale entry with what is still owed (quantity − picked); each trip is a move.
create table hw_pickups (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  customer text not null check (trim(customer) <> ''),
  phone text,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index hw_pickups_department_idx on hw_pickups (department_id, created_at desc);
alter table hw_pickups enable row level security;
create trigger hw_pickups_audit after insert or update or delete on hw_pickups
  for each row execute function log_change();

create table hw_pickup_lines (
  id uuid primary key default gen_random_uuid(),
  pickup_id uuid not null references hw_pickups(id) on delete cascade,
  entry_id uuid not null unique references stock_entries(id) on delete cascade,  -- the sale
  item_id uuid not null references items(id) on delete cascade,
  unit_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  picked numeric(14,3) not null default 0 check (picked >= 0 and picked <= quantity),
  cancelled boolean not null default false,  -- its sale was undone
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete cascade
);
create index hw_pickup_lines_pickup_idx on hw_pickup_lines (pickup_id);
alter table hw_pickup_lines enable row level security;
create trigger hw_pickup_lines_audit after insert or update or delete on hw_pickup_lines
  for each row execute function log_change();

create table hw_pickup_moves (
  id uuid primary key default gen_random_uuid(),
  line_id uuid not null references hw_pickup_lines(id) on delete cascade,
  quantity numeric(14,3) not null check (quantity > 0),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index hw_pickup_moves_line_idx on hw_pickup_moves (line_id);
alter table hw_pickup_moves enable row level security;
create trigger hw_pickup_moves_audit after insert or update or delete on hw_pickup_moves
  for each row execute function log_change();

-- Keeps Defects and For pick-up in step when an entry is reversed (Undo, or Reverse in History):
-- a reversed defect entry marks its defect 'undone' (refused once the defect is closed: reopen it first); a reversed
-- repair puts its defect back to waiting; a reversed sale cancels its pick-up line (refused once some was picked up).
create function hw_follow_reversal() returns trigger language plpgsql as $$
declare
  d hw_defects;
  l hw_pickup_lines;
begin
  if new.reverses is null then return null; end if;
  select * into d from hw_defects where entry_id = new.reverses;
  if found then
    if d.status <> 'waiting' then raise exception 'This defect is already closed: reopen it in Defects before undoing it.'; end if;
    update hw_defects set status = 'undone' where id = d.id;
  end if;
  update hw_defects set status = 'waiting', repair_entry_id = null, closed_note = null, closed_by = null, closed_at = null
    where repair_entry_id = new.reverses;
  select * into l from hw_pickup_lines where entry_id = new.reverses;
  if found then
    if l.picked > 0 then raise exception 'Some of this sale was already picked up: undo the pick-ups in For pick-up first.'; end if;
    update hw_pickup_lines set cancelled = true where id = l.id;
  end if;
  return null;
end $$;
create trigger stock_entries_hw_follow after insert on stock_entries
  for each row execute function hw_follow_reversal();

-- Writes the lines that take p_quantity off a department's shelf into entry p_entry: from p_unit_ids in order (a merged
-- row's units, oldest item first), each by batch, from lot p_lot only when given ('' = stock with no lot). p_priced: a sale, each line at its
-- unit's price (refused with no price). Refuses serial items (they go by serial number) and stock that falls short.
create function hw_take(p_entry uuid, p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_lot text, p_priced boolean)
returns void language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  b record;
  v_take numeric;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  for i in 1..coalesce(array_length(p_unit_ids, 1), 0) loop
    exit when v_left <= 0;
    select * into v_unit from item_units where id = p_unit_ids[i];
    if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
    perform check_not_serial(v_unit.item_id);
    for b in select s.expires_on, s.lot_no, s.quantity from stock_balances s
      where s.department_id = p_dept and s.unit_id = v_unit.id and s.quantity > 0 and not s.held
        and (p_lot is null or s.lot_no is not distinct from nullif(p_lot, ''))
      order by s.expires_on nulls last, s.lot_no nulls last, s.id
    loop
      exit when v_left <= 0;
      if p_priced and v_unit.price is null then
        raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
      end if;
      v_take := least(b.quantity, v_left);
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (p_entry, v_unit.item_id, v_unit.id, p_dept, -v_take, case when p_priced then v_unit.price end, b.expires_on, b.lot_no);
      v_left := v_left - v_take;
    end loop;
  end loop;
  if v_left > 0 then
    raise exception 'Not enough stock%: only % here.', case when p_lot = '' then ' without a lot' when p_lot is not null then ' in lot ' || p_lot else '' end, fmt_qty(p_quantity - v_left);
  end if;
end $$;

-- Sells ('sale') or uses ('use') chosen serial numbers: one entry dated p_at (null = now), a line per unit, serials
-- marked sold. Like record_sale_serials, which can't be dated back.
create function hw_sell_serials(p_dept uuid, p_serial_ids uuid[], p_kind text, p_note text, p_user uuid, p_at timestamptz)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_unit item_units;
  v_bad text;
  b record;
  v_serial uuid;
begin
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_dept) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values (p_kind, p_dept, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  for v_unit in select * from item_units where id in (select unit_id from unit_serials where id = any(p_serial_ids)) loop
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    for b in select * from take_stock(p_dept, v_unit.id, (select count(*) from unit_serials where id = any(p_serial_ids) and unit_id = v_unit.id)) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_dept, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
  end loop;
  for v_serial in select id from unit_serials where id = any(p_serial_ids) order by serial loop
    perform serial_move(v_entry, v_serial, 'sold', p_dept);
  end loop;
  return v_entry;
end $$;

-- Takes stock off the shelf into Defects: p_quantity from p_unit_ids (in order, from lot p_lot when given), or the
-- serial numbers p_serial_ids (then marked 'defect'). One 'defect' entry (note: the reason) and its hw_defects row.
-- p_source: 'stock' (Mark defective) or 'return' (a customer's defective return). Returns the entry id.
create function hw_mark_defective(p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_serial_ids uuid[], p_lot text,
  p_reason text, p_source text, p_user uuid, p_at timestamptz default null)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_unit item_units;
  v_bad text;
  b record;
  v_serial uuid;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Choose the reason it''s defective.'; end if;
  if not exists (select 1 from departments where id = p_dept) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values ('defect', p_dept, trim(p_reason), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  if coalesce(cardinality(p_serial_ids), 0) > 0 then
    select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_dept) limit 1;
    if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
    if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
      raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
    end if;
    for v_unit in select * from item_units where id in (select unit_id from unit_serials where id = any(p_serial_ids)) loop
      for b in select * from take_stock(p_dept, v_unit.id, (select count(*) from unit_serials where id = any(p_serial_ids) and unit_id = v_unit.id)) loop
        insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
          values (v_entry, v_unit.item_id, v_unit.id, p_dept, -b.batch_qty, b.batch_expires, b.batch_lot);
      end loop;
    end loop;
    for v_serial in select id from unit_serials where id = any(p_serial_ids) order by serial loop
      perform serial_move(v_entry, v_serial, 'defect', p_dept);
    end loop;
  else
    perform hw_take(v_entry, p_dept, p_unit_ids, p_quantity, nullif(upper(trim(p_lot)), ''), false);
  end if;
  insert into hw_defects (department_id, entry_id, source, reason, created_by, created_at)
    values (p_dept, v_entry, p_source, trim(p_reason), p_user, coalesce(p_at, now()));
  return v_entry;
end $$;

-- A customer brings stock back: p_quantity of a merged row (record_return, onto its first unit), or the serial
-- numbers typed in p_serials (sold here before; they go back in stock). p_defective: it goes straight on to Defects
-- with p_reason instead of staying on the shelf. Returns the entry ids (the return, then the defect).
create function hw_take_back(p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_serials text[], p_defective boolean,
  p_reason text, p_note text, p_user uuid, p_at timestamptz)
returns uuid[] language plpgsql as $$
declare
  v_entry uuid;
  v_ids uuid[];
  v_serial_ids uuid[] := '{}';
  v_text text;
  s unit_serials;
  v_unit item_units;
begin
  if p_defective and coalesce(trim(p_reason), '') = '' then raise exception 'Choose the reason it''s defective.'; end if;
  if coalesce(cardinality(p_serials), 0) > 0 then
    insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
      values ('return', p_dept, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
      returning id into v_entry;
    for v_text in select distinct upper(trim(x)) from unnest(p_serials) x where trim(x) <> '' loop
      select * into s from unit_serials where serial = v_text and unit_id = any(p_unit_ids);
      if not found then raise exception 'Serial number % isn''t one of these.', v_text; end if;
      if not (s.state = 'sold' and s.department_id is not distinct from p_dept) then
        raise exception 'Serial number % wasn''t sold here.', v_text;
      end if;
      select * into v_unit from item_units where id = s.unit_id;
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price)
        values (v_entry, v_unit.item_id, v_unit.id, p_dept, 1, v_unit.price);
      perform serial_move(v_entry, s.id, 'stock', p_dept);
      v_serial_ids := v_serial_ids || s.id;
    end loop;
    if cardinality(v_serial_ids) = 0 then raise exception 'Type the serial numbers brought back.'; end if;
    v_ids := array[v_entry];
  else
    v_ids := array[record_return(p_dept, p_unit_ids, p_quantity, p_note, p_user, p_at)];
  end if;
  if p_defective then
    v_ids := v_ids || hw_mark_defective(p_dept, p_unit_ids[1:1], p_quantity, v_serial_ids, null, p_reason, 'return', p_user, p_at);
  end if;
  return v_ids;
end $$;

-- Hardware's sell list: sells ('sale'), uses ('use') or takes back ('return') several products at once, all saved or
-- none, one entry per line (openings before the sale they served; a defective return's defect after it). p_lines:
-- [{ unit_ids, quantity, lot?, no_lot?, serial_ids?, serials?, defective?, reason? }]: serial_ids sells chosen serial numbers,
-- lot sells from that lot only and no_lot from stock with none (no packs are opened either way), serials (typed) and defective are for returns. p_customer (a sale
-- only): the customer picks up later, so a pick-up with a line per sold line is made. Returns the entry ids.
create function hw_sell(p_dept uuid, p_kind text, p_lines jsonb, p_note text, p_customer text, p_phone text, p_user uuid, p_at timestamptz default null)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_units uuid[];
  v_serial_ids uuid[];
  v_lot text;
  v_qty numeric;
  v_new uuid[];
  v_ids uuid[] := '{}';
  v_pickup uuid;
  v_entry uuid;
begin
  if p_kind is null or p_kind not in ('sale', 'use', 'return') then raise exception 'Choose whether this was sold, used or returned.'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to the list.';
  end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_dept) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if coalesce(trim(p_customer), '') <> '' then
    if p_kind <> 'sale' then raise exception 'Only a sale can be picked up later.'; end if;
    insert into hw_pickups (department_id, customer, phone, created_by, created_at)
      values (p_dept, trim(p_customer), nullif(trim(p_phone), ''), p_user, coalesce(p_at, now())) returning id into v_pickup;
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_units := array(select jsonb_array_elements_text(coalesce(v_line -> 'unit_ids', '[]')))::uuid[];
    v_serial_ids := array(select jsonb_array_elements_text(coalesce(v_line -> 'serial_ids', '[]')))::uuid[];
    v_lot := case when coalesce((v_line ->> 'no_lot')::boolean, false) then '' else nullif(upper(trim(v_line ->> 'lot')), '') end;
    v_qty := (v_line ->> 'quantity')::numeric;
    begin
      if p_kind = 'return' then
        v_new := hw_take_back(p_dept, v_units, v_qty, array(select jsonb_array_elements_text(coalesce(v_line -> 'serials', '[]'))),
          coalesce((v_line ->> 'defective')::boolean, false), v_line ->> 'reason', p_note, p_user, p_at);
      elsif cardinality(v_serial_ids) > 0 then
        v_new := array[hw_sell_serials(p_dept, v_serial_ids, p_kind, p_note, p_user, p_at)];
      elsif v_lot is not null then
        insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
          values (p_kind, p_dept, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
          returning id into v_entry;
        perform hw_take(v_entry, p_dept, v_units, v_qty, v_lot, p_kind = 'sale');
        v_new := array[v_entry];
      else
        v_new := record_sale_fifo(p_dept, v_units, v_qty, p_kind, p_note, p_user, p_at);
      end if;
    exception when raise_exception then
      raise exception '%: %', coalesce((select i.brand || ' ' || i.type || ' (' || u.name || ')' from item_units u join items i on i.id = u.item_id where u.id = v_units[1]), 'A line'), sqlerrm;
    end;
    v_ids := v_ids || v_new;
    if v_pickup is not null then
      -- The sale is the line's last entry (openings come first); what it took is what the customer collects.
      insert into hw_pickup_lines (pickup_id, entry_id, item_id, unit_id, quantity)
        select v_pickup, v_new[cardinality(v_new)], (array_agg(item_id order by id))[1], (array_agg(unit_id order by id))[1], -sum(quantity)
        from stock_lines where entry_id = v_new[cardinality(v_new)];
    end if;
  end loop;
  return v_ids;
end $$;

-- Hardware's lots (tile shade, paint batch): gives p_quantity of one unit's stock in lot p_from_lot (null = none) the
-- lot p_lot (empty = none), as one 'lot' entry (− old lot, + new lot, same expiry). Undone with reverse_entry.
create function hw_set_lot(p_dept uuid, p_unit_id uuid, p_from_lot text, p_quantity numeric, p_lot text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_lot text := nullif(upper(trim(p_lot)), '');
  v_unit item_units;
  v_left numeric := p_quantity;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if v_lot is not distinct from p_from_lot then raise exception 'That stock already has this lot.'; end if;
  select * into v_unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  insert into stock_entries (kind, department_id, created_by) values ('lot', p_dept, p_user) returning id into v_entry;
  for b in select s.expires_on, s.quantity from stock_balances s
    where s.department_id = p_dept and s.unit_id = p_unit_id and s.lot_no is not distinct from p_from_lot and not s.held and s.quantity > 0
    order by s.expires_on nulls last, s.id
  loop
    exit when v_left <= 0;
    v_take := least(b.quantity, v_left);
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, v_unit.item_id, p_unit_id, p_dept, -v_take, b.expires_on, p_from_lot),
             (v_entry, v_unit.item_id, p_unit_id, p_dept, v_take, b.expires_on, v_lot);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then raise exception 'Not enough stock: only % % here%.', fmt_qty(p_quantity - v_left), v_unit.name, coalesce(' in lot ' || p_from_lot, ' without a lot'); end if;
  return v_entry;
end $$;

-- Closes a waiting defect: 'written_off', 'supplier' (sent back), or 'repaired' (a 'repair' entry puts the same stock,
-- with its lot, and serial numbers back on the shelf). Returns the repair entry's id (null otherwise).
create function hw_close_defect(p_defect uuid, p_status text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  d hw_defects;
  v_entry uuid;
  m serial_moves;
begin
  if p_status is null or p_status not in ('written_off', 'supplier', 'repaired') then raise exception 'Choose how this defect ended.'; end if;
  select * into d from hw_defects where id = p_defect for update;
  if not found or d.status = 'undone' then raise exception 'That defect no longer exists. Refresh the page and try again.'; end if;
  if d.status <> 'waiting' then raise exception 'This defect is already closed. Refresh the page to see it.'; end if;
  if p_status = 'repaired' then
    insert into stock_entries (kind, department_id, note, created_by) values ('repair', d.department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      select v_entry, item_id, unit_id, department_id, -quantity, expires_on, lot_no from stock_lines where entry_id = d.entry_id order by id;
    for m in select * from serial_moves where entry_id = d.entry_id order by id loop
      perform serial_move(v_entry, m.serial_id, 'stock', d.department_id);
    end loop;
  end if;
  update hw_defects set status = p_status, repair_entry_id = v_entry, closed_note = nullif(trim(p_note), ''), closed_by = p_user, closed_at = now()
    where id = d.id;
  return v_entry;
end $$;

-- Reopens a closed defect: back to waiting. A repaired one's repair is reversed (its stock leaves the shelf again, if
-- it's all still there); hw_follow_reversal does the rest.
create function hw_reopen_defect(p_defect uuid, p_user uuid) returns void language plpgsql as $$
declare
  d hw_defects;
begin
  select * into d from hw_defects where id = p_defect for update;
  if not found or d.status = 'undone' then raise exception 'That defect no longer exists. Refresh the page and try again.'; end if;
  if d.status = 'waiting' then raise exception 'This defect is already waiting. Refresh the page to see it.'; end if;
  if d.status = 'repaired' then
    perform reverse_entry(d.repair_entry_id, 'Defect reopened', p_user);
  else
    update hw_defects set status = 'waiting', closed_note = null, closed_by = null, closed_at = null where id = d.id;
  end if;
end $$;

-- A pick-up trip: p_quantity of one line (null = all that's left), or every line of pick-up p_pickup with something left.
-- Returns the moves' ids (for Undo).
create function hw_pick_up(p_dept uuid, p_line uuid, p_pickup uuid, p_quantity numeric, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  l hw_pickup_lines;
  v_qty numeric;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  for l in select pl.* from hw_pickup_lines pl join hw_pickups p on p.id = pl.pickup_id
    where p.department_id = p_dept and not pl.cancelled and pl.picked < pl.quantity
      and (pl.id = p_line or pl.pickup_id = p_pickup)
    order by pl.id for update of pl
  loop
    v_qty := coalesce(p_quantity, l.quantity - l.picked);
    if v_qty <= 0 then raise exception 'Enter a quantity above 0.'; end if;
    if l.picked + v_qty > l.quantity then raise exception 'Only % left to pick up.', fmt_qty(l.quantity - l.picked); end if;
    insert into hw_pickup_moves (line_id, quantity, created_by) values (l.id, v_qty, p_user) returning id into v_id;
    update hw_pickup_lines set picked = picked + v_qty where id = l.id;
    v_ids := v_ids || v_id;
  end loop;
  if cardinality(v_ids) = 0 then raise exception 'Nothing is left to pick up there. Refresh the page to see it.'; end if;
  return v_ids;
end $$;

-- Undoes pick-up trips (a wrong tap): the quantities are owed again.
create function hw_undo_pick_up(p_dept uuid, p_moves uuid[]) returns void language plpgsql as $$
declare
  m hw_pickup_moves;
begin
  for m in select mv.* from hw_pickup_moves mv join hw_pickup_lines pl on pl.id = mv.line_id join hw_pickups p on p.id = pl.pickup_id
    where mv.id = any(p_moves) and p.department_id = p_dept for update of mv
  loop
    update hw_pickup_lines set picked = picked - m.quantity where id = m.line_id;
    delete from hw_pickup_moves where id = m.id;
  end loop;
end $$;

-- 4. The Hardware department --------------------------------------------------------------------------------------------

insert into departments (name, code, considerations) values ('Hardware', 'hardware', '{serials}');
insert into department_settings (department_id, defect_reasons, pickup_wait_days)
  select id, array['Broken', 'Damaged in storage', 'Defective from supplier', 'Returned by customer', 'Missing parts'], 14
  from departments where code = 'hardware';

commit;
