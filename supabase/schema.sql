-- Server uses the service role key, so RLS stays on with no public policies.

-- One row per login. Create users with `npm run create-user` in server/.
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username = lower(username)),
  role text not null default 'encoder' check (role in ('admin', 'encoder'))
);
alter table profiles enable row level security;

create table items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  product_code text unique,
  quantity integer not null default 0 check (quantity >= 0),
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
