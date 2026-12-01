-- One-time update for input limits and the sign-in lockout. Run once in the Supabase SQL editor; schema.sql already
-- has it. Adds things only: existing data is unchanged, and values saved before a limit existed stay as they are.

begin;

alter table settings
  -- Largest amounts one entry accepts (stops typos like 10000 for 100): a quantity in any unit, a price per unit,
  -- and what one pack holds.
  add column max_quantity integer not null default 1000 check (max_quantity between 1 and 1000000000),
  add column max_price integer not null default 20000 check (max_price between 1 and 1000000000),
  add column max_contents integer not null default 1000 check (max_contents between 1 and 1000000),
  -- Longest text each field accepts, in characters.
  add column max_name_length integer not null default 100 check (max_name_length between 10 and 500),
  add column max_code_length integer not null default 50 check (max_code_length between 3 and 100),
  add column max_unit_length integer not null default 20 check (max_unit_length between 2 and 50),
  add column max_supplier_length integer not null default 100 check (max_supplier_length between 10 and 500),
  add column max_note_length integer not null default 500 check (max_note_length between 50 and 5000),
  add column max_department_name_length integer not null default 100 check (max_department_name_length between 10 and 500),
  add column max_department_code_length integer not null default 10 check (max_department_code_length between 2 and 50),
  add column max_search_length integer not null default 100 check (max_search_length between 10 and 500),
  -- Sign-in lockout: this many failed sign-ins or reset-link requests for one login within the minutes below, and
  -- that login waits.
  add column login_max_attempts integer not null default 3 check (login_max_attempts between 1 and 20),
  add column login_lockout_minutes integer not null default 15 check (login_lockout_minutes between 1 and 1440);

-- Failed sign-ins and reset-link requests, per login (the account's email, or what was typed for an unknown login).
-- Cleared on a successful sign-in; rows older than the lockout window are deleted as new attempts come in.
create table login_attempts (
  id bigint generated always as identity primary key,
  login text not null,
  at timestamptz not null default now()
);
create index login_attempts_login_idx on login_attempts (login, at);
alter table login_attempts enable row level security;

-- open_pack: the count found can be short, never more than the pack holds.
create or replace function open_pack(p_department_id uuid, p_unit_id uuid, p_count numeric, p_actual numeric, p_note text, p_user uuid)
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
  if v_actual > p_count * unit.contains then
    raise exception 'The count found can''t be more than the expected %.', fmt_qty(p_count * unit.contains);
  end if;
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

commit;
