-- One-time update: departments no longer have their own prices (one central price per unit, everywhere), and central
-- can release an item only once it is ready: every unit priced and what each bigger unit holds set. Run once in the
-- Supabase SQL editor; schema.sql already has it. Past sales keep the price they recorded, and the audit log keeps
-- every department price change. Stock already at departments is unchanged.

begin;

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
create or replace function release_stock(p_unit_id uuid, p_quantity numeric, p_department_id uuid, p_note text, p_user uuid)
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

-- A department opens p_count packs of one unit (boxes) into the smaller unit they hold (pc): −p_count box,
-- +the pieces. What a pack holds ("1 box = 50 pc") and the smaller unit's price are set by the admin at central
-- (Edit item) beforehand; until both are set, opening is refused, so pieces never reach a shelf unpriced.
-- p_actual is the count actually found (a short or damaged box) and needs a p_note when it differs. Returns the entry id.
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
create or replace function record_sale(p_department_id uuid, p_unit_id uuid, p_quantity numeric, p_kind text, p_note text, p_user uuid)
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

drop table department_prices;

commit;
