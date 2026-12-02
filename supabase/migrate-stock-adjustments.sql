-- One-time update for stock-count adjustments. Run once in the Supabase SQL editor; schema.sql already has it.
-- Adds a ledger entry kind and a function; existing data is unchanged.

begin;

alter table stock_entries drop constraint stock_entries_kind_check;
alter table stock_entries add constraint stock_entries_kind_check
  check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust'));

create function adjust_stock(p_unit_id uuid, p_counted numeric, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_current numeric;
  v_entry uuid;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for the adjustment.'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the count found (0 or more).'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  select quantity into v_current from stock_balances where department_id is null and unit_id = p_unit_id for update;
  v_current := coalesce(v_current, 0);
  if p_counted = v_current then
    raise exception 'The count matches the % % on record. Nothing to adjust.', fmt_qty(v_current), unit.name;
  end if;
  insert into stock_entries (kind, note, created_by) values ('adjust', trim(p_reason), p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
    values (v_entry, unit.item_id, unit.id, null, p_counted - v_current);
  return v_entry;
end $$;

commit;
