-- One-time cleanup. Run once in the Supabase SQL editor; schema.sql already has the rules it adds.
-- 1. Deletes every item saved before brand and type existed (either one missing), with its history and its stock at
--    central and every department (delete_item). The audit log keeps each deletion.
-- 2. Makes brand and type required on the table itself, so no item can be saved without them again.
-- One transaction: if anything fails, nothing is deleted.

begin;

do $$
declare
  r record;
begin
  for r in select id, name from items where coalesce(trim(brand), '') = '' or coalesce(trim(type), '') = '' loop
    raise notice 'Deleting %', r.name;
    perform delete_item(r.id);
  end loop;
end $$;

alter table items
  alter column brand set not null,
  alter column type set not null,
  add constraint items_brand_type_check check (trim(brand) <> '' and trim(type) <> '');

-- Brand and type can no longer be missing, so readiness checks only prices and pack contents.
create or replace function item_setup_missing(p_item_id uuid) returns text language sql stable as $$
  select nullif(concat_ws(', ',
    (select string_agg('the price of ' || name, ', ' order by created_at) from item_units where item_id = p_item_id and price is null),
    (select string_agg('what 1 ' || name || ' holds', ', ' order by created_at)
       from (select name, created_at from item_units where item_id = p_item_id and contains_unit_id is null
             order by created_at desc offset 1) older)
  ), '')
$$;

commit;
