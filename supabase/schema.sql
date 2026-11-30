create table items (
  id bigint generated always as identity primary key,
  name text not null,
  sku text unique,
  quantity integer not null default 0 check (quantity >= 0),
  created_at timestamptz not null default now()
);
-- Server uses the service role key, so RLS stays on with no public policies.
alter table items enable row level security;

-- One row per login. Create users with `npm run create-user` in server/.
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username = lower(username)),
  role text not null default 'encoder' check (role in ('admin', 'encoder'))
);
alter table profiles enable row level security;

-- Who added each item (set by the server).
alter table items add column created_by uuid references profiles(id);
