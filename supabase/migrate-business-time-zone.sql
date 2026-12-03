-- Expiry follows the business's time zone, and Remove expired takes a whole batch. Run once in the Supabase SQL editor;
-- schema.sql already has it.
-- 1. settings.time_zone (default Asia/Manila) and business_today(): today there. Selling, using, opening packs, Remove
--    expired and the dashboard's Expired and Expiring counts use it instead of the UTC date, so stock expires at local
--    midnight.
-- 2. remove_expired takes a product code's units (boxes and loose tablets) and removes everything left of the batch.

begin;

alter table settings add column time_zone text not null default 'Asia/Manila' check (time_zone <> '');

create function business_today() returns date language plpgsql stable as $$
begin
  return (now() at time zone (select time_zone from settings where singleton))::date;
end $$;

create or replace function take_stock(p_dept uuid, p_unit_id uuid, p_quantity numeric, p_fresh boolean default false)
returns table (batch_expires date, batch_lot text, batch_qty numeric) language plpgsql as $$
declare
  b record;
  v_left numeric := p_quantity;
  v_have numeric;
  v_expired numeric;
begin
  for b in select s.expires_on, s.lot_no, s.quantity from stock_balances s
    where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and s.quantity > 0 and not s.held
      and (not p_fresh or s.expires_on is null or s.expires_on >= business_today())
    order by s.expires_on nulls last, s.lot_no nulls last, s.id
  loop
    exit when v_left <= 0;
    batch_expires := b.expires_on;
    batch_lot := b.lot_no;
    batch_qty := least(b.quantity, v_left);
    v_left := v_left - batch_qty;
    return next;
  end loop;
  if v_left > 0 then
    select coalesce(sum(s.quantity) filter (where not p_fresh or s.expires_on is null or s.expires_on >= business_today()), 0),
      coalesce(sum(s.quantity) filter (where p_fresh and s.expires_on < business_today()), 0)
      into v_have, v_expired from stock_balances s
      where s.department_id is not distinct from p_dept and s.unit_id = p_unit_id and not s.held;
    if v_have = 0 and v_expired > 0 then
      raise exception 'Only expired stock of % is left at %: remove it in Expiry tracking.',
        (select i.name from item_units u join items i on i.id = u.item_id where u.id = p_unit_id),
        (select name from departments where id = p_dept);
    end if;
    raise exception 'Not enough stock: only % % of % at %.',
      fmt_qty(v_have), (select name from item_units where id = p_unit_id),
      (select i.name from item_units u join items i on i.id = u.item_id where u.id = p_unit_id),
      coalesce((select name from departments where id = p_dept), 'the central inventory')
        || case when v_expired > 0 then ' that hasn''t expired (' || fmt_qty(v_expired) || ' more expired: remove it in Expiry tracking)' else '' end;
  end if;
end $$;

create or replace function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid, p_at timestamptz default null)
returns uuid[] language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  v_pack item_units;
  v_have numeric;
  v_take numeric;
  v_ids uuid[] := '{}';
  v_entry uuid;
  b record;
  v_fresh boolean := department_has(p_department_id, 'expiry'); -- expired stock is never sold or used (take_stock)
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held and (not v_fresh or expires_on is null or expires_on >= business_today());
  for v_pack in
    select iu.* from item_units iu join items i on i.id = iu.item_id
    where iu.contains_unit_id = any(p_unit_ids) and iu.contains > 0 order by i.created_at, iu.created_at
  loop
    exit when v_have >= p_quantity;
    select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_pack.id and not held and (not v_fresh or expires_on is null or expires_on >= business_today());
    v_take := least(v_take, ceil((p_quantity - v_have) / v_pack.contains));
    continue when v_take <= 0;
    v_ids := v_ids || open_pack(p_department_id, v_pack.id, v_take, null, 'Opened for a ' || p_kind, p_user);
    v_have := v_have + v_take * v_pack.contains;
  end loop;
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  for i in 1..coalesce(array_length(p_unit_ids, 1), 0) loop
    exit when v_left <= 0;
    select * into v_unit from item_units where id = p_unit_ids[i];
    if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = v_unit.id and not held and (not v_fresh or expires_on is null or expires_on >= business_today());
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
    perform check_not_serial(v_unit.item_id);
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    for b in select * from take_stock(p_department_id, v_unit.id, v_take, v_fresh) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    -- Expired stock (loose, or in packs that open into it) is what's missing: say where it went.
    if v_fresh and exists (select 1 from stock_balances where department_id = p_department_id and not held and quantity > 0
        and expires_on < business_today() and (unit_id = any(p_unit_ids) or unit_id in (select id from item_units where contains_unit_id = any(p_unit_ids)))) then
      if v_left = p_quantity then raise exception 'Only expired stock left: remove it in Expiry tracking.'; end if;
      raise exception 'Not enough stock: only % here that hasn''t expired. Remove the expired stock in Expiry tracking.', fmt_qty(p_quantity - v_left);
    end if;
    raise exception 'Not enough stock: only % here.', fmt_qty(p_quantity - v_left);
  end if;
  return v_ids || v_entry;
end $$;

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
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on <= business_today() + p_expiry_days) as expiring,
        (select count(distinct s.product) from stock s where s.department_id = d.id and s.expires_on < business_today()) as expired,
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

-- Its arguments changed: the old one goes.
drop function remove_expired(uuid, uuid, date, text, numeric, uuid);

create function remove_expired(p_department_id uuid, p_unit_ids uuid[], p_expires_on date, p_lot_no text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  b record;
begin
  if not department_has(p_department_id, 'expiry') then raise exception 'This department doesn''t track expiry dates.'; end if;
  if p_expires_on is null or p_expires_on >= business_today() then raise exception 'That stock hasn''t expired. Sell or use it instead.'; end if;
  perform check_not_serial(item_id) from item_units where id = any(p_unit_ids);
  insert into stock_entries (kind, department_id, note, created_by)
    values ('use', p_department_id, 'Expired, removed from shelf', p_user) returning id into v_entry;
  for b in select s.item_id, s.unit_id, s.quantity from stock_balances s
    where s.department_id = p_department_id and s.unit_id = any(p_unit_ids) and s.expires_on = p_expires_on
      and s.lot_no is not distinct from p_lot_no and not s.held and s.quantity > 0
    for update
  loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, b.item_id, b.unit_id, p_department_id, -b.quantity, p_expires_on, p_lot_no);
  end loop;
  if not found then raise exception 'That stock is no longer here. Refresh the page and try again.'; end if;
  return v_entry;
end $$;

commit;
