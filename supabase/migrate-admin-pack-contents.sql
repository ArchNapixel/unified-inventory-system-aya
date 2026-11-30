-- One-time update: the admin sets what a pack holds and the smaller unit's price at central (Edit item), and
-- departments can't open a pack until both are set. Run once in the Supabase SQL editor; schema.sql already has it.
-- Existing stock and history are unchanged, and earlier openings keep the counts they recorded.

begin;

drop function open_pack(uuid, uuid, numeric, text, numeric, boolean, numeric, text, uuid);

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
  if coalesce((select price from department_prices where department_id = p_department_id and unit_id = inner_unit.id), inner_unit.price) is null then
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

commit;
