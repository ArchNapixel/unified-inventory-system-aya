-- One-time update: every item needs a product code. Run once in the Supabase SQL editor; schema.sql already has it.
-- Changes no data. If any item still has no code, it stops and names them: give each a code in Edit item, then run
-- this again.

begin;

do $$
declare
  missing text;
begin
  select string_agg(format('%s (%s %s)', name, brand, type), ', ' order by name) into missing
    from items where product_code is null;
  if missing is not null then
    raise exception 'These items have no product code yet: %. Set one in Edit item, then run this again.', missing;
  end if;
end $$;

alter table items alter column product_code set not null;

commit;
