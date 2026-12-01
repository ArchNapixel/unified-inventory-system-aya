-- One-time update for the Master Dashboard. Run once in the Supabase SQL editor; schema.sql already has it.
-- Adds a read-only function: existing data is unchanged.

begin;

-- Master Dashboard: central stock value and one summary per active department, the same for every department.
-- Stock value is on hand × the unit's current price (unpriced units count as 0). A product is a brand + type, as on
-- the department page; it's low when any unit it has in stock is at or under p_low. Sales (₱ from the price saved on
-- each line, and how many), uses and the last delivery leave out reversed entries; sales and uses count from p_since.
-- Only the server (service role) may call it.
create function dashboard(p_since timestamptz, p_low numeric) returns json language sql stable set search_path = public as $$
  with stock as (
    select b.department_id, lower(i.brand || '|' || i.type) as product, b.quantity, b.quantity * coalesce(u.price, 0) as value
    from stock_balances b join items i on i.id = b.item_id join item_units u on u.id = b.unit_id
    where b.quantity > 0
  ),
  products as (
    select department_id, product, bool_or(quantity <= p_low) as low from stock where department_id is not null group by 1, 2
  ),
  live as (
    select e.* from stock_entries e
    where e.department_id is not null and e.reverses is null
      and not exists (select 1 from stock_entries r where r.reverses = e.id)
  )
  select json_build_object(
    'central_value', (select coalesce(sum(value), 0) from stock where department_id is null),
    'departments', coalesce((select json_agg(x order by x.name) from (
      select d.id, d.name, d.code,
        (select coalesce(sum(value), 0) from stock s where s.department_id = d.id) as stock_value,
        (select count(*) from products p where p.department_id = d.id) as products,
        (select count(*) from products p where p.department_id = d.id and p.low) as low,
        (select coalesce(sum(-l.quantity * l.price), 0) from live e join stock_lines l on l.entry_id = e.id and l.department_id = d.id
          where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales_value,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'use' and e.created_at >= p_since) as uses,
        (select max(created_at) from live e where e.department_id = d.id and e.kind = 'release') as last_delivery
      from departments d where d.active
    ) x), '[]')
  )
$$;
revoke execute on function dashboard(timestamptz, numeric) from public, anon, authenticated;
grant execute on function dashboard(timestamptz, numeric) to service_role;

commit;
