-- One-time update: the Master Dashboard's Today view shows sales by hour. Run once in the Supabase SQL editor; schema.sql
-- already has it. Replaces dashboard() with the same arguments plus a sales_by_hour result. Existing data is unchanged.

begin;

-- Master Dashboard: central stock value and one summary per active department, the same for every department.
-- Stock value is on hand × the unit's current price (unpriced units count as 0). A product is a brand + type, as on
-- the department page; it's low when its largest unit in stock (bulk units first, then by name) is at or under the
-- lowest reorder level among its items, or p_low where none has one. Sales (₱ from the price saved on
-- each line, less returns, and how many), uses and the last delivery leave out reversed entries; sales and uses count from p_since.
-- A department with the 'expiry' consideration also gets how many of its products have a batch that is expired
-- (expired) or expires within p_expiry_days (expiring, expired ones included).
-- sales_by_day: sales (less returns) per day in time zone p_tz from p_prev (the previous period's start), for the trend
-- and the comparison; sales_by_hour: the same by hour of the day (0-23) from p_since, for the Today view. central_waiting: each item with stock at central and when it last came in. running_low: each
-- LOW product at a department with what was sold or used of it over the last p_cover_days days, at the line's price
-- (sales) or the unit's current price (uses), and the days its stock lasts at that pace (null = none sold or used).
-- Only the server (service role) may call it.
create or replace function dashboard(p_since timestamptz, p_prev timestamptz, p_tz text, p_low numeric, p_expiry_days integer, p_cover_days integer)
returns json language sql stable set search_path = public as $$
  with stock as (
    select b.department_id, b.item_id, lower(i.brand || '|' || i.type) as product, i.brand, i.type, b.quantity,
      b.quantity * coalesce(u.price, 0) as value, i.low_stock_level as level, u.contains is null as loose, u.name as unit, b.expires_on
    from stock_balances b join items i on i.id = b.item_id join item_units u on u.id = b.unit_id
    where b.quantity > 0
  ),
  products as (
    select department_id, product, min(brand) as brand, min(type) as type, sum(value) as value,
      (array_agg(unit order by loose, unit))[1] as unit,
      (array_agg(total order by loose, unit))[1] as quantity,
      -- Units of the same name at different items add up, as on the department page.
      (array_agg(total order by loose, unit))[1] <= coalesce(min(level), p_low) as low
    from (
      select department_id, product, min(brand) as brand, min(type) as type, unit, loose, sum(quantity) as total,
        sum(value) as value, min(level) as level
      from stock where department_id is not null group by department_id, product, unit, loose
    ) s group by 1, 2
  ),
  live as (
    select e.* from stock_entries e
    where e.department_id is not null and e.reverses is null
      and not exists (select 1 from stock_entries r where r.reverses = e.id)
  ),
  -- ponytail: days left is by value (₱ on hand ÷ ₱ sold or used per day), so units of different sizes need no conversion;
  -- a product whose units are priced very differently per piece reads a little off.
  used as (
    select e.department_id, lower(i.brand || '|' || i.type) as product, sum(-l.quantity * coalesce(l.price, u.price, 0)) as value
    from live e join stock_lines l on l.entry_id = e.id and l.department_id = e.department_id
      join items i on i.id = l.item_id join item_units u on u.id = l.unit_id
    where e.kind in ('sale', 'use', 'return') and e.created_at >= now() - make_interval(days => p_cover_days)
    group by 1, 2
  )
  select json_build_object(
    'central_value', (select coalesce(sum(value), 0) from stock where department_id is null),
    'departments', coalesce((select json_agg(x order by x.name) from (
      select d.id, d.name, d.code,
        d.considerations,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on <= current_date + p_expiry_days) as expiring,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on < current_date) as expired,
        (select coalesce(sum(value), 0) from stock s where s.department_id = d.id) as stock_value,
        (select count(*) from products p where p.department_id = d.id) as products,
        (select count(*) from products p where p.department_id = d.id and p.low) as low,
        (select coalesce(sum(-l.quantity * l.price), 0) from live e join stock_lines l on l.entry_id = e.id and l.department_id = d.id
          where e.department_id = d.id and e.kind in ('sale', 'return') and e.created_at >= p_since) as sales_value,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'sale' and e.created_at >= p_since) as sales,
        (select count(*) from live e where e.department_id = d.id and e.kind = 'use' and e.created_at >= p_since) as uses,
        (select max(created_at) from live e where e.department_id = d.id and e.kind = 'release') as last_delivery
      from departments d where d.active
    ) x), '[]'),
    'sales_by_day', coalesce((select json_agg(x order by x.day) from (
      select (e.created_at at time zone p_tz)::date as day, sum(-l.quantity * l.price) as value
      from live e join stock_lines l on l.entry_id = e.id and l.department_id = e.department_id
        join departments d on d.id = e.department_id and d.active
      where e.kind in ('sale', 'return') and e.created_at >= p_prev
      group by 1
    ) x), '[]'),
    'sales_by_hour', coalesce((select json_agg(x order by x.hour) from (
      select extract(hour from e.created_at at time zone p_tz)::int as hour, sum(-l.quantity * l.price) as value
      from live e join stock_lines l on l.entry_id = e.id and l.department_id = e.department_id
        join departments d on d.id = e.department_id and d.active
      where e.kind in ('sale', 'return') and e.created_at >= p_since
      group by 1
    ) x), '[]'),
    'central_waiting', coalesce((select json_agg(x order by x.received nulls first, x.name) from (
      select i.id, i.name, i.brand, i.type, i.product_code, sum(s.value) as value,
        json_agg(json_build_object('unit', s.unit, 'quantity', s.quantity) order by s.loose, s.unit) as units,
        (select max(e.created_at) from stock_entries e join stock_lines l on l.entry_id = e.id
          where l.item_id = i.id and l.department_id is null and e.kind = 'receive'
            and not exists (select 1 from stock_entries r where r.reverses = e.id)) as received
      from (
        select item_id, unit, loose, sum(quantity) as quantity, sum(value) as value
        from stock where department_id is null group by 1, 2, 3
      ) s join items i on i.id = s.item_id
      group by i.id
    ) x), '[]'),
    'running_low', coalesce((select json_agg(x order by x.days_left nulls last, x.department, x.brand, x.type) from (
      select p.department_id, d.name as department, p.brand, p.type, p.unit, p.quantity, p.value,
        coalesce(u.value, 0) as used_value,
        case when u.value > 0 then floor(p.value / (u.value / p_cover_days)) end as days_left
      from products p join departments d on d.id = p.department_id and d.active
        left join used u on u.department_id = p.department_id and u.product = p.product
      where p.low
    ) x), '[]')
  )
$$;
revoke execute on function dashboard(timestamptz, timestamptz, text, numeric, integer, integer) from public, anon, authenticated;
grant execute on function dashboard(timestamptz, timestamptz, text, numeric, integer, integer) to service_role;

commit;
