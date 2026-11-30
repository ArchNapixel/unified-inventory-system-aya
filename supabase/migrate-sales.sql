-- One-time update for department sales and use (phase 4). Run once in the Supabase SQL editor;
-- schema.sql already has it. Adds things only: existing stock and history are unchanged.

begin;

alter table stock_entries
  drop constraint stock_entries_kind_check,
  add constraint stock_entries_kind_check check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use')),
  drop constraint stock_entries_open_department_check,
  add constraint stock_entries_department_check check (kind not in ('open', 'sale', 'use') or department_id is not null);

-- Sales only: the price per unit when sold, so later price changes don't rewrite it.
alter table stock_lines add column price numeric(12,2) check (price >= 0);

-- A department sells p_quantity of one unit (p_kind 'sale') or uses it up itself ('use': supplies it consumes, no money).
-- A sale records the price that applies there at that moment (the department price, else the unit's normal price) on
-- its line; a unit with no price can't be sold. Admins undo either with reverse_entry. Returns the entry id.
create function record_sale(p_department_id uuid, p_unit_id uuid, p_quantity numeric, p_kind text, p_note text, p_user uuid)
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
    v_price := coalesce((select price from department_prices where department_id = p_department_id and unit_id = unit.id), unit.price);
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

commit;
