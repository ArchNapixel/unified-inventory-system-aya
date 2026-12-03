-- Pharmacy enters expiry dates itself: a department with the 'expiry' consideration dates stock that arrived without one
-- (or corrects a date) with set_expiry, saved as a new ledger entry kind, 'date'. Run once in the Supabase SQL editor;
-- schema.sql already has it.

begin;

alter table stock_entries drop constraint stock_entries_kind_check;
alter table stock_entries add constraint stock_entries_kind_check
  check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust', 'return', 'date'));

-- A department dates stock that arrived without an expiry date, or corrects a batch's date: p_quantity of one unit
-- moves from the batch (p_from_expires, p_from_lot; null = none) to (p_expires_on, p_lot_no), as one 'date' entry.
-- Only departments with the 'expiry' consideration; the lot changes only with 'lots' (otherwise it stays). A past date
-- is allowed: expired stock is warn-only. Staff and admins; undone with reverse_entry. Returns the entry id.
create function set_expiry(p_department_id uuid, p_unit_id uuid, p_from_expires date, p_from_lot text, p_quantity numeric,
  p_expires_on date, p_lot_no text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_lot text := case when department_has(p_department_id, 'lots') then nullif(upper(trim(p_lot_no)), '') else p_from_lot end;
  v_have numeric;
  v_entry uuid;
begin
  if not department_has(p_department_id, 'expiry') then raise exception 'This department doesn''t track expiry dates.'; end if;
  if p_expires_on is null then raise exception 'Enter the expiry date.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if p_expires_on = p_from_expires and v_lot is not distinct from p_from_lot then
    raise exception 'That stock already has this expiry date. Nothing to change.';
  end if;
  perform 1 from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on is not distinct from p_from_expires and lot_no is not distinct from p_from_lot
    for update;
  select coalesce(sum(quantity), 0) into v_have from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on is not distinct from p_from_expires and lot_no is not distinct from p_from_lot;
  if p_quantity > v_have then
    raise exception 'Only % % of that stock here. Refresh the page and try again.', fmt_qty(v_have), unit.name;
  end if;
  insert into stock_entries (kind, department_id, created_by) values ('date', p_department_id, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no) values
    (v_entry, unit.item_id, unit.id, p_department_id, -p_quantity, p_from_expires, p_from_lot),
    (v_entry, unit.item_id, unit.id, p_department_id, p_quantity, p_expires_on, v_lot);
  return v_entry;
end $$;

commit;
