-- One-time cleanup: wipes Hardware's data (for example seed-hardware-sample-data.sql). Run once in the Supabase SQL editor.
-- THIS DELETES DATA AND CAN'T BE UNDONE.
-- Deletes: Hardware's items (every item whose type is in Hardware's catalog) with their units, serial numbers, whole
-- history (central deliveries, releases, sales, counts, defects...) and stock everywhere; Hardware's Defects, For pick-up,
-- catalog and stock requests; brands and types no item or catalog uses afterwards.
-- Keeps: other departments' items and stock, accounts, departments, Settings (Hardware's own too) and the audit log.
-- Stops without deleting anything if a Hardware item is used by another department, or if a ledger entry mixes Hardware
-- and other items (deleting it would leave the other items' stock wrong).
-- One transaction: if anything fails, nothing is deleted.

begin;

create temp table hw_items on commit drop as
  select i.id, i.brand, i.type from items i
  where lower(i.type) in (select lower(t.name) from catalog_items c join types t on t.id = c.type_id
    join departments d on d.id = c.department_id where d.code = 'hardware');

do $$
declare
  v_dept uuid := (select id from departments where code = 'hardware');
  v_item uuid;
begin
  if v_dept is null then raise exception 'No hardware department.'; end if;
  if exists (select 1 from stock_lines l join hw_items h on h.id = l.item_id where l.department_id <> v_dept) then
    raise exception 'A Hardware item has stock history at another department. Nothing deleted.';
  end if;
  if exists (select 1 from stock_lines l where l.department_id = v_dept and l.item_id not in (select id from hw_items)) then
    raise exception 'Hardware has stock of an item outside its catalog. Nothing deleted.';
  end if;
  if exists (select 1 from stock_lines a join stock_lines b on b.entry_id = a.entry_id
    where a.item_id in (select id from hw_items) and b.item_id not in (select id from hw_items)) then
    raise exception 'A ledger entry mixes Hardware and other items. Nothing deleted.';
  end if;

  delete from hw_pickups where department_id = v_dept;  -- its lines and trips go with it (on delete cascade)
  for v_item in select id from hw_items loop
    perform delete_item(v_item);  -- history, stock, serials and units; Defects go with their entries
  end loop;

  -- Hardware entries with no lines left (none expected), then its other records.
  perform set_config('app.deleting_item', 'on', true);
  delete from stock_entries e where e.department_id = v_dept and e.reverses is not null
    and not exists (select 1 from stock_lines l where l.entry_id = e.id);
  delete from stock_entries e where e.department_id = v_dept
    and not exists (select 1 from stock_lines l where l.entry_id = e.id);
  perform set_config('app.deleting_item', '', true);
  delete from hw_defects where department_id = v_dept;  -- none expected: they go with their entries
  delete from stock_requests where department_id = v_dept;  -- its lines go with it (on delete cascade)
  delete from catalog_categories where department_id = v_dept;  -- its catalog items go with it (on delete cascade)
end $$;

-- Brands and types the Hardware items used, if nothing uses them now.
delete from brands b where lower(b.name) in (select lower(brand) from hw_items)
  and not exists (select 1 from items i where lower(i.brand) = lower(b.name));
delete from types t where lower(t.name) in (select lower(type) from hw_items)
  and not exists (select 1 from items i where lower(i.type) = lower(t.name))
  and not exists (select 1 from catalog_items c where c.type_id = t.id);

-- Check: Hardware's counts all 0.
select
  (select count(*) from hw_items) as items_deleted,
  (select count(*) from stock_lines l join departments d on d.id = l.department_id where d.code = 'hardware') as stock_lines,
  (select count(*) from stock_balances s join departments d on d.id = s.department_id where d.code = 'hardware') as stock_balances,
  (select count(*) from stock_entries e join departments d on d.id = e.department_id where d.code = 'hardware') as stock_entries,
  (select count(*) from hw_defects f join departments d on d.id = f.department_id where d.code = 'hardware') as defects,
  (select count(*) from hw_pickups p join departments d on d.id = p.department_id where d.code = 'hardware') as pickups,
  (select count(*) from stock_requests r join departments d on d.id = r.department_id where d.code = 'hardware') as stock_requests,
  (select count(*) from catalog_categories c join departments d on d.id = c.department_id where d.code = 'hardware') as catalog_categories;

commit;
