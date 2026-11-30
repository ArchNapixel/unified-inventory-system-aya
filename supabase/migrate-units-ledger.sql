-- One-time conversion to units per item and the stock ledger (phase 1). Run once in the Supabase SQL editor.
-- Download a backup first (Database → Backups). Needs the earlier reversal update (stock_movements.reverses).
-- Runs in one transaction: if any total doesn't match, it stops with an error and nothing changes.
-- Items with stock but no delivery on record get an opening-stock delivery (step 3b).

begin;

alter table settings add column decimal_units text[] not null default array['kg', 'g', 'L', 'mL', 'm', 'cm', 'ft', 'gal'];

-- New tables and functions, copied from schema.sql.
-- The units an item comes in, each with its own price: "box" and "pc" of the same pen.
-- The central encoder only adds the bulk unit stock arrives in; how many of a smaller unit one holds
-- ("1 box = 50 pc") is set later by an admin or, once stock reaches it, the department (contains / contains_unit_id).
create table item_units (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  contains numeric(14,3) check (contains > 0),
  contains_unit_id uuid,
  decimals boolean not null default false,  -- quantities like 2.5 allowed (kg, L, m); set from Settings when the unit is added
  -- Selling price per unit, set only by admins (the owner). Null = needs a price; unpriced units can't be released.
  price numeric(12,2) check (price >= 0),
  created_at timestamptz not null default now(),
  unique (item_id, id),  -- target of the (item_id, unit_id) foreign keys, so a unit always belongs to the line's item
  foreign key (item_id, contains_unit_id) references item_units (item_id, id),
  check ((contains is null) = (contains_unit_id is null)),
  check (contains_unit_id <> id)
);
create unique index item_units_name_key on item_units (item_id, lower(name));
alter table item_units enable row level security;
create trigger item_units_audit after insert or update or delete on item_units
  for each row execute function log_change();

-- Stock ledger. Every stock change is an entry (one action: a delivery, a release, a reversal) with lines
-- (what it added to or took from each place). Entries and lines are never edited or deleted; mistakes are reversed.
-- Items and departments with ledger lines can't be deleted (on delete restrict), so history stays complete.
create table stock_entries (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('receive', 'release', 'reverse')),
  department_id uuid references departments(id) on delete restrict,  -- the department a release (or its reversal) went to
  supplier text,  -- deliveries only
  note text,      -- on a reversal: the reason
  reverses uuid unique references stock_entries(id) on delete restrict,  -- unique: an entry can be reversed only once
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  check ((kind = 'reverse') = (reverses is not null)),
  check (kind <> 'reverse' or coalesce(trim(note), '') <> ''),
  check (kind <> 'release' or department_id is not null)
);
create index stock_entries_created_at_idx on stock_entries (created_at desc);
create index stock_entries_department_idx on stock_entries (department_id);
alter table stock_entries enable row level security;
create trigger stock_entries_audit after insert on stock_entries
  for each row execute function log_change();

create table stock_lines (
  id bigint generated always as identity primary key,
  entry_id uuid not null references stock_entries(id) on delete restrict,
  item_id uuid not null references items(id) on delete restrict,
  unit_id uuid not null,
  department_id uuid references departments(id) on delete restrict,  -- the place; null = central inventory
  quantity numeric(14,3) not null check (quantity <> 0),             -- + adds stock at the place, − takes it away
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete restrict
);
create index stock_lines_entry_idx on stock_lines (entry_id);
create index stock_lines_item_idx on stock_lines (item_id);
create index stock_lines_department_idx on stock_lines (department_id);
alter table stock_lines enable row level security;

-- Stock on hand per place and unit, kept by the stock_lines trigger. Never below 0.
create table stock_balances (
  id bigint generated always as identity primary key,
  department_id uuid references departments(id) on delete restrict,  -- null = central inventory
  item_id uuid not null references items(id) on delete restrict,
  unit_id uuid not null,
  quantity numeric(14,3) not null default 0 check (quantity >= 0),
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete restrict,
  unique nulls not distinct (department_id, unit_id)
);
alter table stock_balances enable row level security;

-- "1,250.5": quantities in messages, with comma thousands separators and no trailing zeros.
create function fmt_qty(q numeric) returns text language sql immutable as $$
  select rtrim(to_char(q, 'FM999,999,999,990.999'), '.')
$$;

-- Applies each line to its place's balance. Refuses decimals on whole-number units and stock below 0,
-- which rolls back the whole entry.
create function apply_stock_line() returns trigger language plpgsql as $$
declare
  unit item_units;
  v_current numeric;
begin
  select * into unit from item_units where id = new.unit_id;
  if not unit.decimals and new.quantity <> trunc(new.quantity) then
    raise exception '% can''t be split. Enter a whole number.', unit.name;
  end if;
  select quantity into v_current from stock_balances
    where department_id is not distinct from new.department_id and unit_id = new.unit_id
    for update;
  if coalesce(v_current, 0) + new.quantity < 0 then
    raise exception 'Not enough stock: only % % of % at %.',
      fmt_qty(coalesce(v_current, 0)), unit.name, (select name from items where id = new.item_id),
      coalesce((select name from departments where id = new.department_id), 'the central inventory');
  end if;
  -- Not an upsert: Postgres checks quantity >= 0 on the row an upsert proposes, so every decrease would fail.
  if v_current is null then
    insert into stock_balances (department_id, item_id, unit_id, quantity) values (new.department_id, new.item_id, new.unit_id, new.quantity);
  else
    update stock_balances set quantity = quantity + new.quantity
      where department_id is not distinct from new.department_id and unit_id = new.unit_id;
  end if;
  return null;
end $$;

create trigger stock_lines_apply after insert on stock_lines
  for each row execute function apply_stock_line();

-- Ledger rows can never be changed or removed, even with the service role key.
create function ledger_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception '% is append-only: reverse an entry instead of changing it', tg_table_name;
end $$;

create trigger stock_entries_no_update_delete before update or delete on stock_entries
  for each row execute function ledger_is_append_only();
create trigger stock_lines_no_update_delete before update or delete on stock_lines
  for each row execute function ledger_is_append_only();

-- The only ways stock changes. Each runs in one transaction: everything saves or nothing does.
-- p_user is the signed-in user (also sent as x-user-id for the audit log).

-- Stock arriving at the central inventory. p_item_id null creates the item from p_name and p_product_code.
-- A unit the item doesn't have yet is added (p_decimals, and p_price only from admins). Returns the entry id.
create function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_unit text, p_decimals boolean, p_price numeric,
  p_quantity numeric, p_supplier text, p_note text, p_user uuid
) returns uuid language plpgsql as $$
declare
  v_item uuid := p_item_id;
  v_unit uuid;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if v_item is null then
    insert into items (name, product_code, created_by) values (p_name, p_product_code, p_user) returning id into v_item;
  end if;
  select id into v_unit from item_units where item_id = v_item and lower(name) = lower(trim(p_unit));
  if v_unit is null then
    insert into item_units (item_id, name, decimals, price) values (v_item, trim(p_unit), p_decimals, p_price) returning id into v_unit;
  end if;
  insert into stock_entries (kind, supplier, note, created_by) values ('receive', p_supplier, p_note, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, quantity) values (v_entry, v_item, v_unit, p_quantity);
  return v_entry;
end $$;

-- Central inventory → a department, in one unit. The unit needs a price, so nothing reaches a department unpriced.
create function release_stock(p_unit_id uuid, p_quantity numeric, p_department_id uuid, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  dept departments;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  select * into dept from departments where id = p_department_id;
  if not found then raise exception 'That department no longer exists. Refresh the page and try again.'; end if;
  if not dept.active then raise exception 'That department is inactive. Choose another one.'; end if;
  if unit.price is null then
    raise exception '% (%) has no price yet. Ask the owner to set one before releasing it.', (select name from items where id = unit.item_id), unit.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('release', p_department_id, p_note, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity) values
    (v_entry, unit.item_id, unit.id, null, -p_quantity),
    (v_entry, unit.item_id, unit.id, p_department_id, p_quantity);
  return v_entry;
end $$;

-- Undoes an entry with an opposite one: the same lines with the signs flipped. p_reason is required.
-- Fails (and changes nothing) when the stock is no longer there, e.g. a delivery that was already released.
create function reverse_entry(p_entry_id uuid, p_reason text, p_user uuid)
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
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
    select v_entry, item_id, unit_id, department_id, -quantity from stock_lines where entry_id = original.id order by id;
  return v_entry;
end $$;

-- Converting history isn't a user action: keep it out of the audit log, and build balances in one go below.
alter table item_units disable trigger item_units_audit;
alter table stock_entries disable trigger stock_entries_audit;
alter table stock_lines disable trigger stock_lines_apply;

-- 1. Each item gets one unit: its current unit name and price.
insert into item_units (item_id, name, decimals, price, created_at)
  select i.id, i.unit, exists (select 1 from unnest(s.decimal_units) d where lower(d) = lower(i.unit)), i.price, i.created_at
  from items i cross join settings s;

-- 2. Each movement becomes an entry with the same id, date, user, supplier, note and reversal link.
insert into stock_entries (id, kind, department_id, supplier, note, reverses, created_by, created_at)
  select id,
    case when reverses is not null then 'reverse' when direction = 'in' then 'receive' else 'release' end,
    department_id, supplier, note, reverses, created_by, created_at
  from stock_movements;

-- 3. Lines: the central inventory gets + for stock in and − for stock out; the department, if any, the opposite.
insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
  select m.id, m.item_id, u.id, null, case when m.direction = 'in' then m.quantity else -m.quantity end
  from stock_movements m join item_units u on u.item_id = m.item_id
  union all
  select m.id, m.item_id, u.id, m.department_id, case when m.direction = 'in' then -m.quantity else m.quantity end
  from stock_movements m join item_units u on u.item_id = m.item_id
  where m.department_id is not null;

-- 3b. Opening stock. Some items got stock without a delivery on record (a starting quantity, or an edit in the
-- table editor), so their history alone doesn't add up to their quantity. Each gets one delivery for the
-- difference, dated when the item was created. Stock that went down without a record is left to a person:
-- the script stops and names those items.
create temp table opening on commit drop as
  select gen_random_uuid() as entry_id, i.id as item_id, i.created_by, i.created_at,
    i.quantity - coalesce((select sum(case when m.direction = 'in' then m.quantity else -m.quantity end)
                           from stock_movements m where m.item_id = i.id), 0) as quantity
  from items i;
delete from opening where quantity = 0;
do $$
begin
  if exists (select 1 from opening where quantity < 0) then
    raise exception 'Stock went down without a record for: %. Nothing was changed.',
      (select string_agg(i.name, ', ' order by i.name) from opening o join items i on i.id = o.item_id where o.quantity < 0);
  end if;
end $$;
insert into stock_entries (id, kind, note, created_by, created_at)
  select entry_id, 'receive', 'Opening stock: in the system before deliveries were recorded', created_by, created_at from opening;
insert into stock_lines (entry_id, item_id, unit_id, quantity)
  select o.entry_id, o.item_id, u.id, o.quantity from opening o join item_units u on u.item_id = o.item_id;

-- 4. Balances from the lines (a negative total fails the quantity >= 0 check and stops everything).
insert into stock_balances (department_id, item_id, unit_id, quantity)
  select department_id, item_id, unit_id, sum(quantity) from stock_lines
  group by department_id, item_id, unit_id having sum(quantity) <> 0;

-- 5. Safety check: central stock must equal each item's quantity, and department stock the old department totals.
do $$
begin
  if exists (
    select 1 from items i
    left join stock_balances b on b.item_id = i.id and b.department_id is null
    where coalesce(b.quantity, 0) <> i.quantity
  ) then
    raise exception 'Central stock doesn''t match the old quantities. Nothing was changed.';
  end if;
  if exists (
    select 1 from department_stock d
    full join (select department_id, item_id, quantity from stock_balances where department_id is not null) b
      using (department_id, item_id)
    where coalesce(d.quantity, 0) <> coalesce(b.quantity, 0)
  ) then
    raise exception 'Department stock doesn''t match the old totals. Nothing was changed.';
  end if;
end $$;

alter table item_units enable trigger item_units_audit;
alter table stock_entries enable trigger stock_entries_audit;
alter table stock_lines enable trigger stock_lines_apply;

-- 6. Only now remove the old model. Audit Log entries for past movements stay readable.
drop view department_stock;
drop table stock_movements;
drop function apply_stock_movement();
drop function fill_reversal();
alter table items drop column quantity, drop column unit, drop column price;

commit;
