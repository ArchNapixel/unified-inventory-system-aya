-- One-time update for opening packs and department prices (phase 3). Run once in the Supabase SQL editor;
-- schema.sql already has it. Adds things only: existing stock and history are unchanged.

begin;

alter table stock_entries
  drop constraint stock_entries_kind_check,
  add constraint stock_entries_kind_check check (kind in ('receive', 'release', 'reverse', 'open')),
  add constraint stock_entries_open_department_check check (kind <> 'open' or department_id is not null);

-- A department opens p_count packs of one unit (boxes) into the smaller unit they hold (pc): −p_count box,
-- +the pieces. The first time a unit is opened its contents aren't known yet, so p_inner_unit and p_contains say
-- them ("1 box = 50 pc"); a smaller unit the item doesn't have yet is added (p_inner_decimals, no price).
-- Afterwards the saved contents are used and those two arguments are ignored. p_actual is the count actually found
-- (a short or damaged box) and needs a p_note when it differs. Returns the entry id.
create function open_pack(
  p_department_id uuid, p_unit_id uuid, p_count numeric, p_inner_unit text, p_contains numeric,
  p_inner_decimals boolean, p_actual numeric, p_note text, p_user uuid
) returns uuid language plpgsql as $$
declare
  unit item_units;
  v_inner uuid;
  v_contains numeric;
  v_actual numeric;
  v_at uuid;
  v_entry uuid;
begin
  if p_count is null or p_count <= 0 then raise exception 'Enter how many to open.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;

  if unit.contains_unit_id is null then
    if coalesce(trim(p_inner_unit), '') = '' or p_contains is null or p_contains <= 0 then
      raise exception 'Enter what 1 % holds: how many, and the unit (such as pc).', unit.name;
    end if;
    select id into v_inner from item_units where item_id = unit.item_id and lower(name) = lower(trim(p_inner_unit));
    if v_inner = unit.id then raise exception '1 % can''t hold %. Choose a smaller unit.', unit.name, unit.name; end if;
    if v_inner is null then
      insert into item_units (item_id, name, decimals) values (unit.item_id, trim(p_inner_unit), coalesce(p_inner_decimals, false))
        returning id into v_inner;
    else
      -- Following "contains" from the smaller unit must never lead back here (box → pc → box).
      v_at := v_inner;
      for step in 1..50 loop
        exit when v_at is null;
        if v_at = unit.id then raise exception '% already holds %, so 1 % can''t hold it.', trim(p_inner_unit), unit.name, unit.name; end if;
        select contains_unit_id into v_at from item_units where id = v_at;
      end loop;
    end if;
    update item_units set contains = p_contains, contains_unit_id = v_inner where id = unit.id;
    v_contains := p_contains;
  else
    v_inner := unit.contains_unit_id;
    v_contains := unit.contains;
  end if;

  v_actual := coalesce(p_actual, p_count * v_contains);
  if v_actual < 0 then raise exception 'The count found can''t be below 0.'; end if;
  if v_actual <> p_count * v_contains and coalesce(trim(p_note), '') = '' then
    raise exception 'Add a note saying why the count differs from the expected %.', fmt_qty(p_count * v_contains);
  end if;

  insert into stock_entries (kind, department_id, note, created_by)
    values ('open', p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
    values (v_entry, unit.item_id, unit.id, p_department_id, -p_count);
  if v_actual > 0 then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
      values (v_entry, unit.item_id, v_inner, p_department_id, v_actual);
  end if;
  return v_entry;
end $$;

-- A department's own selling price for a unit, set by admins. No row = the unit's normal price applies.
create table department_prices (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete cascade,
  unit_id uuid not null references item_units(id) on delete cascade,
  price numeric(12,2) not null check (price >= 0),
  unique (department_id, unit_id)
);
alter table department_prices enable row level security;
create trigger department_prices_audit after insert or update or delete on department_prices
  for each row execute function log_change();

commit;
