-- Server uses the service role key, so RLS stays on with no public policies.

-- One row per login. Admins manage accounts on the Accounts page (or `npm run create-user` in server/).
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username = lower(username)),
  role text not null default 'encoder' check (role in ('admin', 'encoder')),
  -- Deactivated accounts can't sign in; accounts are never deleted, so the audit history keeps their names.
  active boolean not null default true
);
alter table profiles enable row level security;

create table items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  product_code text unique,
  quantity integer not null default 0 check (quantity >= 0),
  unit text not null default 'pcs',
  -- Selling price per unit, set only by admins (the owner). Null = needs a price; unpriced items can't be released.
  price numeric(12,2) check (price >= 0),
  created_by uuid references profiles(id),  -- set by the server
  created_at timestamptz not null default now()
);
alter table items enable row level security;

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

-- Stock movements: the only way quantities change after an item is added.
-- Items and departments with movements can't be deleted (on delete restrict), so history stays complete.
create table stock_movements (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete restrict,
  direction text not null check (direction in ('in', 'out')),
  quantity integer not null check (quantity > 0),
  department_id uuid references departments(id) on delete restrict,
  note text,
  supplier text,  -- stock in only
  -- Set on a reversal: the movement it undoes. Unique, so an entry can be reversed only once. note = the reason.
  reverses uuid unique references stock_movements(id) on delete restrict,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  -- Reversing a delivery is an `out` with no department.
  constraint stock_movements_out_needs_department check (direction <> 'out' or department_id is not null or reverses is not null),
  constraint stock_movements_reversal_needs_reason check (reverses is null or coalesce(trim(note), '') <> '')
);
create index stock_movements_item_idx on stock_movements (item_id);
create index stock_movements_department_idx on stock_movements (department_id);
create index stock_movements_created_at_idx on stock_movements (created_at desc);
alter table stock_movements enable row level security;

-- Applies each movement to the item's quantity in the same transaction.
-- Releasing more than is in stock trips items' quantity >= 0 check and rolls the whole insert back.
create function apply_stock_movement() returns trigger language plpgsql as $$
begin
  update items
    set quantity = quantity + case when new.direction = 'in' then new.quantity else -new.quantity end
    where id = new.item_id;
  return null;
end $$;

-- A reversal copies the item, quantity and department from the movement it undoes and flips the direction,
-- so nothing can record a reversal that doesn't exactly cancel the original. Reversals can't be reversed.
create function fill_reversal() returns trigger language plpgsql as $$
declare
  original stock_movements;
begin
  if new.reverses is null then return new; end if;
  select * into original from stock_movements where id = new.reverses;
  if not found then raise exception 'The entry to reverse no longer exists.'; end if;
  if original.reverses is not null then raise exception 'A reversal can''t be reversed.'; end if;
  new.item_id := original.item_id;
  new.quantity := original.quantity;
  new.department_id := original.department_id;
  new.direction := case original.direction when 'in' then 'out' else 'in' end;
  new.supplier := null;
  return new;
end $$;

create trigger stock_movements_fill_reversal before insert on stock_movements
  for each row execute function fill_reversal();
create trigger stock_movements_apply after insert on stock_movements
  for each row execute function apply_stock_movement();
create trigger stock_movements_audit after insert or update or delete on stock_movements
  for each row execute function log_change();

-- Each department's stock: everything released to it, per item, leaving out reversed releases.
-- A view, so it always matches the movement history. When departments start recording usage, subtract it here.
-- security_invoker: the view obeys the underlying tables' RLS, so only the server can read it.
create view department_stock with (security_invoker = true) as
  select
    department_id,
    item_id,
    sum(quantity)::int as quantity,
    count(*)::int as deliveries,
    max(created_at) as last_received_at
  from stock_movements m
  where direction = 'out' and department_id is not null
    and not exists (select 1 from stock_movements r where r.reverses = m.id)
  group by department_id, item_id;

-- App settings: business values (thresholds, limits, lists, defaults, currency) that admins change on the Settings page.
-- Exactly one row. Changes are recorded in the audit log.
create table settings (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true unique check (singleton),
  low_stock_level integer not null default 10 check (low_stock_level >= 0),
  units text[] not null default array['pcs', 'box', 'ream', 'pack', 'bottle', 'set', 'kg', 'L'],
  default_unit text not null default 'pcs' check (default_unit <> ''),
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
