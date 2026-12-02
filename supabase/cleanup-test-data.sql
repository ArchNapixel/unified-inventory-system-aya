-- One-time cleanup of test data. Run once in the Supabase SQL editor. THIS DELETES DATA AND CAN'T BE UNDONE.
-- 1. Deletes every item with its units, serials, stock (central and every department) and ledger history (delete_item).
-- 2. Resets Settings to their defaults.
-- Keeps: accounts (profiles), departments and their considerations, and the audit log (append-only; it records each
-- item deletion below).
-- One transaction: if anything fails, nothing is deleted.

begin;

do $$
declare
  r record;
begin
  for r in select id, name from items loop
    perform delete_item(r.id);
  end loop;
end $$;

-- The singleton row comes back with every column at its default.
delete from settings;
insert into settings default values;

-- Check: items, ledger and serials should all be 0; departments, profiles and settings should be what you kept.
select
  (select count(*) from items) as items,
  (select count(*) from stock_entries) as stock_entries,
  (select count(*) from stock_lines) as stock_lines,
  (select count(*) from stock_balances) as stock_balances,
  (select count(*) from unit_serials) as unit_serials,
  (select count(*) from departments) as departments_kept,
  (select count(*) from profiles) as profiles_kept,
  (select count(*) from settings) as settings_rows;

commit;
