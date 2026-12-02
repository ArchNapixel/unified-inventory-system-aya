-- One-time update: departments request stock from central. Run once in the Supabase SQL editor; schema.sql already has it.

begin;

-- A department asks central for stock: staff send a list of products and quantities, the owner fills it as a Release
-- stock list. Requests never change stock; the release does. status: open, done (released, in full or in part),
-- declined (by an admin, with a reason in closed_note) or cancelled (by the department).
create table stock_requests (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  note text,
  status text not null default 'open' check (status in ('open', 'done', 'declined', 'cancelled')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  closed_by uuid references profiles(id),
  closed_at timestamptz,
  closed_note text,
  check ((status = 'open') = (closed_at is null))
);
create index stock_requests_open_idx on stock_requests (status, created_at desc);
alter table stock_requests enable row level security;

-- One product per line, as departments and Release stock name it: brand + type + unit ("Faber-Castell", "Dust-Free
-- Eraser", "box"), so it matches whichever items (product codes) central has of it when it's filled.
create table stock_request_lines (
  id bigint generated always as identity primary key,
  request_id uuid not null references stock_requests(id) on delete cascade,
  brand text not null,
  type text not null,
  unit text not null,
  quantity numeric(14,3) not null check (quantity > 0)
);
create index stock_request_lines_request_idx on stock_request_lines (request_id);
alter table stock_request_lines enable row level security;

commit;
