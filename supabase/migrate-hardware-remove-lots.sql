-- Hardware no longer has its own lots (HARDWAREMODULEROADMAP.md, "Ruled out"): drops hw_set_lot and the 'lot' entry
-- kind. Pharmacy's lot numbers (lot_no, the 'lots' consideration, Set expiry) are untouched. hw_sell, hw_take and
-- hw_mark_defective keep their lot parameter; the server no longer sends one. Run once in the Supabase SQL editor;
-- schema.sql already has it.

begin;

do $$
begin
  if exists (select 1 from stock_entries where kind = 'lot') then
    raise exception 'Some stock entries are Hardware lot changes: undo them before removing lots.';
  end if;
end $$;

drop function hw_set_lot(uuid, uuid, text, numeric, text, uuid);

alter table stock_entries drop constraint stock_entries_kind_check;
alter table stock_entries add constraint stock_entries_kind_check
  check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust', 'return', 'date', 'accept', 'defect', 'repair'));
alter table stock_entries drop constraint stock_entries_department_check;
alter table stock_entries add constraint stock_entries_department_check
  check (kind not in ('open', 'sale', 'use', 'return', 'accept', 'defect', 'repair') or department_id is not null);

commit;
