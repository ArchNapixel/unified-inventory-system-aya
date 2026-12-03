-- One-time cleanup: wipes every bit of data except accounts. Run once in the Supabase SQL editor.
-- THIS DELETES DATA AND CAN'T BE UNDONE.
-- Deletes: items and their units, serials, the whole stock ledger and balances, stock requests, catalog categories and
-- items, brands, types, queue tickets, login attempts, and the audit log.
-- Keeps: accounts (auth.users and profiles), departments (coded modules; profiles point at them) and Settings.
-- One transaction: if anything fails, nothing is deleted.

begin;

-- Lets this transaction delete ledger rows (the same flag delete_item uses); it ends with the transaction.
select set_config('app.deleting_item', 'on', true);

delete from serial_moves;
delete from unit_serials;
delete from stock_lines;
delete from stock_entries where reverses is not null;  -- reversals first: they point at originals
delete from stock_entries;
delete from stock_balances;
delete from stock_requests;  -- its lines go with it (on delete cascade)
delete from catalog_categories;  -- its catalog items go with it (on delete cascade)
delete from catalog_items;
delete from items;  -- its units go with it (on delete cascade)
delete from brands;
delete from types;
delete from queue_tickets;
delete from login_attempts;

-- Last, so it also takes the entries the deletes above just logged. The append-only guard is off only for this statement.
alter table audit_log disable trigger audit_log_no_update_delete;
delete from audit_log;
alter table audit_log enable trigger audit_log_no_update_delete;

-- Check: everything 0 except what was kept.
select
  (select count(*) from items) as items,
  (select count(*) from item_units) as item_units,
  (select count(*) from stock_entries) as stock_entries,
  (select count(*) from stock_lines) as stock_lines,
  (select count(*) from stock_balances) as stock_balances,
  (select count(*) from unit_serials) as unit_serials,
  (select count(*) from stock_requests) as stock_requests,
  (select count(*) from catalog_categories) as catalog_categories,
  (select count(*) from catalog_items) as catalog_items,
  (select count(*) from brands) as brands,
  (select count(*) from types) as types,
  (select count(*) from queue_tickets) as queue_tickets,
  (select count(*) from audit_log) as audit_log,
  (select count(*) from profiles) as profiles_kept,
  (select count(*) from departments) as departments_kept,
  (select count(*) from settings) as settings_kept;

commit;
