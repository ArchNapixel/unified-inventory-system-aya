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
