create table items (
  id bigint generated always as identity primary key,
  name text not null,
  sku text unique,
  quantity integer not null default 0 check (quantity >= 0),
  created_at timestamptz not null default now()
);
-- Server uses the service role key, so RLS stays on with no public policies.
alter table items enable row level security;
