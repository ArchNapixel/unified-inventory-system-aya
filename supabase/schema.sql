-- Server uses the service role key, so RLS stays on with no public policies.

-- One row per login. Admins manage accounts on the Accounts page (or `npm run create-user` in server/).
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username = lower(username)),
  -- admin: everything · encoder: central stock in and out · department: one department's own page (department_id, below)
  role text not null default 'encoder' check (role in ('admin', 'encoder', 'department')),
  -- Deactivated accounts can't sign in; accounts are never deleted, so the audit history keeps their names.
  active boolean not null default true
);
alter table profiles enable row level security;

-- An item's units, prices and stock live in item_units and stock_balances.
create table items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  product_code text unique,
  created_by uuid references profiles(id),  -- set by the server
  created_at timestamptz not null default now()
);
alter table items enable row level security;

-- Title Case that keeps the rest of each word as typed (PVC, iPhone, 750ml): the first letter after a space or
-- punctuation is capitalized. Same rule as titleCase in client/src/spelling.ts.
create function title_case(s text) returns text language plpgsql immutable as $$
declare
  result text := '';
  prev text := ' ';
  ch text;
begin
  for i in 1..coalesce(length(s), 0) loop
    ch := substr(s, i, 1);
    if prev !~ '[[:alnum:]''’]' then ch := upper(ch); end if;
    result := result || ch;
    prev := ch;
  end loop;
  return result;
end $$;

-- Every save, from any path: names tidied to single spaces and Title Case, product codes uppercase (blank = none).
create function normalize_item() returns trigger language plpgsql as $$
begin
  new.name := title_case(regexp_replace(trim(new.name), '\s+', ' ', 'g'));
  new.product_code := nullif(upper(trim(new.product_code)), '');
  return new;
end $$;

create trigger items_normalize before insert or update of name, product_code on items
  for each row execute function normalize_item();

-- Audit log: every insert/update/delete on audited tables, written by a trigger so no write path can skip it.
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- null = changed outside the app (e.g. SQL editor). Users with history can't be deleted: deactivate them instead.
  user_id uuid references profiles(id),
  action text not null check (action in ('insert', 'update', 'delete')),
  table_name text not null,
  record_id uuid not null,
  before jsonb,
  after jsonb
);
create index audit_log_at_idx on audit_log (at desc);
alter table audit_log enable row level security;

-- The server sends the signed-in user's id as the x-user-id header on every write.
create function log_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old is not distinct from new then return null; end if;
  insert into audit_log (user_id, action, table_name, record_id, before, after)
  values (
    nullif(current_setting('request.headers', true)::json ->> 'x-user-id', '')::uuid,
    lower(tg_op),
    tg_table_name,
    case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  return null;
end $$;

create trigger items_audit after insert or update or delete on items
  for each row execute function log_change();

-- Entries can never be changed or removed, even with the service role key.
create function audit_log_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;

create trigger audit_log_no_update_delete before update or delete on audit_log
  for each row execute function audit_log_is_append_only();
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function audit_log_is_append_only();

-- Departments that stock is released to. Deactivate instead of deleting once they have releases.
create table departments (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text unique,
  active boolean not null default true,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create unique index departments_name_key on departments (lower(name));
alter table departments enable row level security;
create trigger departments_audit after insert or update or delete on departments
  for each row execute function log_change();

-- Department staff belong to exactly one department; admins and encoders to none.
-- (Added here because profiles is created before departments.)
alter table profiles
  add column department_id uuid references departments(id) on delete restrict,
  add constraint profiles_department_check check ((role = 'department') = (department_id is not null));

-- The units an item comes in, each with its own price: "box" and "pc" of the same pen.
-- The central encoder only adds the bulk unit stock arrives in; how many of a smaller unit one holds
-- ("1 box = 50 pc") is set by an admin at central (contains / contains_unit_id), before a department can open one.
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
  -- open: a department opens packs (−1 box, +50 pc), see open_pack below.
  -- sale / use: a department sells stock or uses it up itself, see record_sale below.
  kind text not null check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use')),
  department_id uuid references departments(id) on delete restrict,  -- the department a release (or its reversal) went to
  supplier text,  -- deliveries only
  note text,      -- on a reversal: the reason
  reverses uuid unique references stock_entries(id) on delete restrict,  -- unique: an entry can be reversed only once
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  check ((kind = 'reverse') = (reverses is not null)),
  check (kind <> 'reverse' or coalesce(trim(note), '') <> ''),
  check (kind <> 'release' or department_id is not null),
  constraint stock_entries_department_check check (kind not in ('open', 'sale', 'use') or department_id is not null)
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
  price numeric(12,2) check (price >= 0),  -- sales only: the price per unit when sold, so later price changes don't rewrite it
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

-- Ledger rows can never be changed or removed, even with the service role key, except by delete_item (below), which
-- marks its own transaction to remove one item's whole history.
create function ledger_is_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('app.deleting_item', true) = 'on' then return old; end if;
  raise exception '% is append-only: reverse an entry instead of changing it', tg_table_name;
end $$;

create trigger stock_entries_no_update_delete before update or delete on stock_entries
  for each row execute function ledger_is_append_only();
create trigger stock_lines_no_update_delete before update or delete on stock_lines
  for each row execute function ledger_is_append_only();

-- Admins delete an item for good, history and all: every ledger entry with a line for it (deliveries, releases,
-- openings, sales, use and their reversals), its stock at central and every department, its units, then the item.
-- One transaction. The audit log keeps the item's and units' deletion.
create function delete_item(p_item_id uuid) returns void language plpgsql as $$
declare
  v_entries uuid[];
begin
  if not exists (select 1 from items where id = p_item_id) then
    raise exception 'That item no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(array_agg(distinct entry_id), '{}') into v_entries from stock_lines where item_id = p_item_id;
  perform set_config('app.deleting_item', 'on', true);
  delete from stock_lines where entry_id = any(v_entries);
  delete from stock_entries where id = any(v_entries) and reverses is not null;  -- reversals first: they point at originals
  delete from stock_entries where id = any(v_entries);
  delete from stock_balances where item_id = p_item_id;
  delete from items where id = p_item_id;  -- its units go with it (on delete cascade)
  perform set_config('app.deleting_item', '', true);
end $$;

-- The only ways stock changes. Each runs in one transaction: everything saves or nothing does.
-- p_user is the signed-in user (also sent as x-user-id for the audit log).

-- Stock arriving at the central inventory. p_item_id null creates the item from p_name and p_product_code.
-- A unit the item doesn't have yet is added (p_decimals), unpriced: admins set prices in Edit item.
-- p_inner_unit + p_contains say what 1 of the unit holds ("1 box holds 20 pcs"), from whoever records the delivery;
-- the smaller unit is added if new (p_inner_decimals, unpriced). Contents already set aren't changed here.
-- Everything saves together or not at all. Returns the entry id.
create function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_unit text, p_decimals boolean,
  p_contains numeric, p_inner_unit text, p_inner_decimals boolean,
  p_quantity numeric, p_supplier text, p_note text, p_user uuid
) returns uuid language plpgsql as $$
declare
  v_item uuid := p_item_id;
  v_unit uuid;
  v_held uuid;
  v_inner uuid;
  v_at uuid;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if v_item is null then
    insert into items (name, product_code, created_by) values (p_name, p_product_code, p_user) returning id into v_item;
  end if;
  select id, contains_unit_id into v_unit, v_held from item_units where item_id = v_item and lower(name) = lower(trim(p_unit));
  if v_unit is null then
    insert into item_units (item_id, name, decimals) values (v_item, trim(p_unit), p_decimals) returning id into v_unit;
  end if;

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
  insert into stock_lines (entry_id, item_id, unit_id, quantity) values (v_entry, v_item, v_unit, p_quantity);
  return v_entry;
end $$;

-- What an item still needs before central can release it, as "the price of pc, what 1 box holds"; null = ready.
-- Every unit needs a price, and every unit but one needs what it holds, so the units form one chain (case → box → pc).
-- The one exempt is the newest unit without contents: usually the smaller unit the admin added last.
-- Same rule as missingSetup in client/src/units.ts.
create function item_setup_missing(p_item_id uuid) returns text language sql stable as $$
  select nullif(concat_ws(', ',
    (select string_agg('the price of ' || name, ', ' order by created_at) from item_units where item_id = p_item_id and price is null),
    (select string_agg('what 1 ' || name || ' holds', ', ' order by created_at)
       from (select name, created_at from item_units where item_id = p_item_id and contains_unit_id is null
             order by created_at desc offset 1) older)
  ), '')
$$;

-- Central inventory → a department, in one unit. The whole item must be ready first (item_setup_missing), so a
-- department can sell and open whatever arrives without waiting on the owner.
create function release_stock(p_unit_id uuid, p_quantity numeric, p_department_id uuid, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  dept departments;
  v_missing text;
  v_entry uuid;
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

-- A department opens p_count packs of one unit (boxes) into the smaller unit they hold (pc): −p_count box,
-- +the pieces. What a pack holds ("1 box = 50 pc") and the smaller unit's price are set by the admin at central
-- (Edit item) beforehand; until both are set, opening is refused, so pieces never reach a shelf unpriced.
-- p_actual is the count actually found (a short or damaged box) and needs a p_note when it differs. Returns the entry id.
create function open_pack(p_department_id uuid, p_unit_id uuid, p_count numeric, p_actual numeric, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  inner_unit item_units;
  v_actual numeric;
  v_entry uuid;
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
  if v_actual <> p_count * unit.contains and coalesce(trim(p_note), '') = '' then
    raise exception 'Add a note saying why the count differs from the expected %.', fmt_qty(p_count * unit.contains);
  end if;

  insert into stock_entries (kind, department_id, note, created_by)
    values ('open', p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
    values (v_entry, unit.item_id, unit.id, p_department_id, -p_count);
  if v_actual > 0 then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
      values (v_entry, unit.item_id, inner_unit.id, p_department_id, v_actual);
  end if;
  return v_entry;
end $$;

-- A department sells p_quantity of one unit (p_kind 'sale') or uses it up itself ('use': supplies it consumes, no money).
-- A sale records the unit's central price at that moment on its line, so later price changes don't rewrite it;
-- a unit with no price can't be sold. Admins undo either with reverse_entry. Returns the entry id.
create function record_sale(p_department_id uuid, p_unit_id uuid, p_quantity numeric, p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_price numeric;
  v_entry uuid;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if p_kind = 'sale' then
    v_price := unit.price;
    if v_price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = unit.item_id), unit.name;
    end if;
  end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price)
    values (v_entry, unit.item_id, unit.id, p_department_id, -p_quantity, v_price);
  return v_entry;
end $$;

-- App settings: business values (thresholds, limits, lists, defaults, currency) that admins change on the Settings page.
-- Exactly one row. Changes are recorded in the audit log.
create table settings (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true unique check (singleton),
  low_stock_level integer not null default 10 check (low_stock_level >= 0),
  units text[] not null default array['pcs', 'box', 'ream', 'pack', 'bottle', 'set', 'kg', 'L'],
  default_unit text not null default 'pcs' check (default_unit <> ''),
  -- New units with these names allow quantities like 2.5 (matched ignoring case).
  decimal_units text[] not null default array['kg', 'g', 'L', 'mL', 'm', 'cm', 'ft', 'gal'],
  recent_deliveries integer not null default 20 check (recent_deliveries between 1 and 500),
  history_limit integer not null default 500 check (history_limit between 50 and 5000),
  page_size integer not null default 10 check (page_size between 5 and 50),
  min_password_length integer not null default 6 check (min_password_length between 6 and 72),
  currency text not null default 'PHP' check (currency ~ '^[A-Z]{3}$')
);
alter table settings enable row level security;
insert into settings default values;
create trigger settings_audit after update on settings
  for each row execute function log_change();
