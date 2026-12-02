-- Departments become fixed, coded modules (client/src/modules). Run once in the Supabase SQL editor.
-- THIS DELETES DATA AND CAN'T BE UNDONE.
--
-- 1. Removes every department and everything that belongs to one: ledger entries (releases, openings, sales, use,
--    reversals), serial sales, department stock, and department-role logins.
-- 2. Stock that had been released to a department comes back to the central inventory, because deleting the release
--    undoes it (central balances are rebuilt from the ledger). Stock already sold or used up is gone.
-- 3. Logins with audit history can't be deleted (the audit log is append-only), so they are deactivated instead.
-- 4. Seeds the one module that exists now: School Supplies (no considerations). Add a module by adding a seed row
--    here-style migration AND a folder in client/src/modules; there is no Add department screen any more.
-- Keeps: central items, units, prices, brands, types, settings, admin/encoder accounts and the audit log.
-- One transaction: if anything fails, nothing is deleted.

begin;

select set_config('app.deleting_item', 'on', true);  -- lets the append-only ledger triggers allow this delete

create temp table gone on commit drop as
  select id from stock_entries where department_id is not null;

-- Serials: sold ones go, ones still in a department return to central.
delete from serial_moves where serial_id in (select id from unit_serials where department_id is not null and state = 'sold');
delete from unit_serials where department_id is not null and state = 'sold';
delete from serial_moves where entry_id in (select id from gone) or from_dept is not null or to_dept is not null;
update unit_serials set department_id = null where department_id is not null;

-- Ledger: reversals first, they point at their originals.
delete from stock_lines where entry_id in (select id from gone);
delete from stock_entries where id in (select id from gone) and reverses is not null;
delete from stock_entries where id in (select id from gone);

-- Balances are the sum of the remaining lines.
delete from stock_balances;
insert into stock_balances (department_id, item_id, unit_id, quantity, expires_on, lot_no)
  select department_id, item_id, unit_id, sum(quantity), expires_on, lot_no
  from stock_lines group by department_id, item_id, unit_id, expires_on, lot_no
  having sum(quantity) > 0;

-- Department logins: delete, or deactivate if the audit log still names them.
do $$
declare
  p record;
begin
  for p in select id from profiles where role = 'department' loop
    begin
      delete from auth.users where id = p.id;  -- the profile goes with it (on delete cascade)
    exception when foreign_key_violation then
      update profiles set role = 'encoder', department_id = null, active = false where id = p.id;
    end;
  end loop;
end $$;

delete from departments;
insert into departments (name, code, considerations) values ('School Supplies', 'school-supplies', '{}');

select set_config('app.deleting_item', '', true);

-- Check: one department; no department rows left anywhere.
select
  (select count(*) from departments) as departments,
  (select count(*) from stock_entries where department_id is not null) as dept_entries,
  (select count(*) from stock_balances where department_id is not null) as dept_balances,
  (select count(*) from profiles where role = 'department') as dept_logins;

commit;
