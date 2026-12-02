-- One-time update: managed Brands and Types lists (rename, merge, deactivate). Run once in the Supabase SQL editor;
-- schema.sql already has it. Starts the lists from the items already saved.

begin;

-- Managed brand and type lists. items.brand and items.type stay text (the group triggers above match on them); these
-- lists sit beside them so an admin can rename, merge and deactivate names. The name is the join key, so rename and
-- merge update the items too, each in one transaction.
-- ponytail: Phase 2's catalog joins to items by this name; move to brand_id / type_id on items if that join hurts.

-- Case, spaces and punctuation ignored: "Coca Cola", "Coca-Cola" and "CocaCola" are one entry.
create function list_key(s text) returns text language sql immutable as $$
  select coalesce(nullif(lower(regexp_replace(s, '[^[:alnum:]]', '', 'g')), ''), lower(s))
$$;

-- The signed-in user the server sent (the x-user-id header), or null outside the app.
create function acting_user() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.headers', true), '')::json ->> 'x-user-id', '')::uuid
$$;

-- ---- brands ----
create table brands (
  id uuid primary key default gen_random_uuid(),
  name text not null check (trim(name) <> ''),
  match_key text not null unique,  -- list_key(name)
  -- Inactive: no longer carried. Items keep it, but nothing new can be saved under it until an admin reactivates it.
  active boolean not null default true,
  created_by uuid references profiles(id),  -- who first typed it (an encoder in Add item, usually)
  created_at timestamptz not null default now()
);
alter table brands enable row level security;
create trigger brands_audit after insert or update or delete on brands
  for each row execute function log_change();

-- The brands with how many items use each, for the admin page and the pickers.
create function list_brands() returns table (id uuid, name text, active boolean, created_at timestamptz, created_by text, items bigint)
language sql stable as $$
  select b.id, b.name, b.active, b.created_at, p.username, coalesce(u.n, 0)
  from brands b
    left join profiles p on p.id = b.created_by
    left join (select list_key(brand) as k, count(*) as n from items group by 1) u on u.k = b.match_key
  order by b.name
$$;

-- Renames the entry and every item that uses it. Refused when another entry already has that name (merge instead).
create function rename_brand(p_id uuid, p_name text) returns void language plpgsql as $$
declare
  v brands;
  v_name text := title_case(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'));
begin
  if v_name = '' then raise exception 'Enter a brand name.'; end if;
  select * into v from brands where id = p_id for update;
  if not found then raise exception 'That brand no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from brands where match_key = list_key(v_name) and id <> p_id) then
    raise exception '“%” is already a brand (spelling and punctuation aside). Merge into it instead.', v_name;
  end if;
  perform set_config('app.managing_lists', 'on', true);
  update brands set name = v_name, match_key = list_key(v_name) where id = p_id;
  update items set brand = v_name where list_key(brand) = v.match_key and brand <> v_name;
  perform set_config('app.managing_lists', '', true);
end $$;

-- What a merge would do to each unit of the source's items: its price and pack contents now, and after joining the
-- group of the same type (the target's items and the source's own, picked the way group_sibling picks).
-- Changes nothing. Rows where old and new match are unchanged.
create function merge_preview_brand(p_source uuid, p_target uuid)
returns table (item_id uuid, item_name text, product_code text, type text, unit text, price numeric, new_price numeric,
               contains numeric, new_contains numeric, inner_unit text, new_inner_unit text)
language sql stable as $$
  select i.id, i.name, i.product_code, i.type, u.name,
    u.price, coalesce(s.price, u.price),
    u.contains, case when s.contains_unit_id is not null then s.contains else u.contains end,
    cu.name, case when s.contains_unit_id is not null then scu.name else cu.name end
  from brands src, brands tgt, items i
    join item_units u on u.item_id = i.id
    left join item_units cu on cu.id = u.contains_unit_id
    left join lateral (
      select s2.* from item_units s2 join items g on g.id = s2.item_id
      where g.id <> i.id and list_key(g.brand) in (src.match_key, tgt.match_key) and lower(g.type) = lower(i.type)
        and lower(s2.name) = lower(u.name)
      order by (s2.price is null), (s2.contains_unit_id is null), s2.created_at
      limit 1
    ) s on true
    left join item_units scu on scu.id = s.contains_unit_id
  where src.id = p_source and tgt.id = p_target and list_key(i.brand) = src.match_key
  order by i.name, u.created_at
$$;

-- Moves every item of the source onto the target (the group triggers above then give them the target group's prices
-- and pack contents; the audit log keeps each item's and unit's old values) and removes the source.
create function merge_brand(p_source uuid, p_target uuid) returns void language plpgsql as $$
declare
  s brands;
  t brands;
begin
  if p_source = p_target then raise exception 'Pick a different brand to merge into.'; end if;
  select * into s from brands where id = p_source for update;
  select * into t from brands where id = p_target for update;
  if s.id is null or t.id is null then raise exception 'That brand no longer exists. Refresh the page and try again.'; end if;
  if not t.active then raise exception 'Reactivate “%” first, or merge into an active brand.', t.name; end if;
  perform set_config('app.managing_lists', 'on', true);
  update items set brand = t.name where list_key(brand) = s.match_key;
  insert into audit_log (user_id, action, table_name, record_id, before, after)
    values (acting_user(), 'update', 'brands', t.id, to_jsonb(s), to_jsonb(t) || jsonb_build_object('merged_from', s.name));
  delete from brands where id = s.id;
  perform set_config('app.managing_lists', '', true);
end $$;

-- Only an entry no item uses can be deleted; otherwise merge it into another or deactivate it.
create function delete_brand(p_id uuid) returns void language plpgsql as $$
declare
  v brands;
begin
  select * into v from brands where id = p_id for update;
  if not found then raise exception 'That brand no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from items where list_key(brand) = v.match_key) then
    raise exception '“%” is used by items, so it can’t be deleted. Merge it into another brand or deactivate it.', v.name;
  end if;
  delete from brands where id = p_id;
end $$;

-- ---- types ----
create table types (
  id uuid primary key default gen_random_uuid(),
  name text not null check (trim(name) <> ''),
  match_key text not null unique,  -- list_key(name)
  -- Inactive: no longer carried. Items keep it, but nothing new can be saved under it until an admin reactivates it.
  active boolean not null default true,
  created_by uuid references profiles(id),  -- who first typed it (an encoder in Add item, usually)
  created_at timestamptz not null default now()
);
alter table types enable row level security;
create trigger types_audit after insert or update or delete on types
  for each row execute function log_change();

-- The types with how many items use each, for the admin page and the pickers.
create function list_types() returns table (id uuid, name text, active boolean, created_at timestamptz, created_by text, items bigint)
language sql stable as $$
  select b.id, b.name, b.active, b.created_at, p.username, coalesce(u.n, 0)
  from types b
    left join profiles p on p.id = b.created_by
    left join (select list_key(type) as k, count(*) as n from items group by 1) u on u.k = b.match_key
  order by b.name
$$;

-- Renames the entry and every item that uses it. Refused when another entry already has that name (merge instead).
create function rename_type(p_id uuid, p_name text) returns void language plpgsql as $$
declare
  v types;
  v_name text := title_case(regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g'));
begin
  if v_name = '' then raise exception 'Enter a type name.'; end if;
  select * into v from types where id = p_id for update;
  if not found then raise exception 'That type no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from types where match_key = list_key(v_name) and id <> p_id) then
    raise exception '“%” is already a type (spelling and punctuation aside). Merge into it instead.', v_name;
  end if;
  perform set_config('app.managing_lists', 'on', true);
  update types set name = v_name, match_key = list_key(v_name) where id = p_id;
  update items set type = v_name where list_key(type) = v.match_key and type <> v_name;
  perform set_config('app.managing_lists', '', true);
end $$;

-- What a merge would do to each unit of the source's items: its price and pack contents now, and after joining the
-- group of the same brand (the target's items and the source's own, picked the way group_sibling picks).
-- Changes nothing. Rows where old and new match are unchanged.
create function merge_preview_type(p_source uuid, p_target uuid)
returns table (item_id uuid, item_name text, product_code text, brand text, unit text, price numeric, new_price numeric,
               contains numeric, new_contains numeric, inner_unit text, new_inner_unit text)
language sql stable as $$
  select i.id, i.name, i.product_code, i.brand, u.name,
    u.price, coalesce(s.price, u.price),
    u.contains, case when s.contains_unit_id is not null then s.contains else u.contains end,
    cu.name, case when s.contains_unit_id is not null then scu.name else cu.name end
  from types src, types tgt, items i
    join item_units u on u.item_id = i.id
    left join item_units cu on cu.id = u.contains_unit_id
    left join lateral (
      select s2.* from item_units s2 join items g on g.id = s2.item_id
      where g.id <> i.id and list_key(g.type) in (src.match_key, tgt.match_key) and lower(g.brand) = lower(i.brand)
        and lower(s2.name) = lower(u.name)
      order by (s2.price is null), (s2.contains_unit_id is null), s2.created_at
      limit 1
    ) s on true
    left join item_units scu on scu.id = s.contains_unit_id
  where src.id = p_source and tgt.id = p_target and list_key(i.type) = src.match_key
  order by i.name, u.created_at
$$;

-- Moves every item of the source onto the target (the group triggers above then give them the target group's prices
-- and pack contents; the audit log keeps each item's and unit's old values) and removes the source.
create function merge_type(p_source uuid, p_target uuid) returns void language plpgsql as $$
declare
  s types;
  t types;
begin
  if p_source = p_target then raise exception 'Pick a different type to merge into.'; end if;
  select * into s from types where id = p_source for update;
  select * into t from types where id = p_target for update;
  if s.id is null or t.id is null then raise exception 'That type no longer exists. Refresh the page and try again.'; end if;
  if not t.active then raise exception 'Reactivate “%” first, or merge into an active type.', t.name; end if;
  perform set_config('app.managing_lists', 'on', true);
  update items set type = t.name where list_key(type) = s.match_key;
  insert into audit_log (user_id, action, table_name, record_id, before, after)
    values (acting_user(), 'update', 'types', t.id, to_jsonb(s), to_jsonb(t) || jsonb_build_object('merged_from', s.name));
  delete from types where id = s.id;
  perform set_config('app.managing_lists', '', true);
end $$;

-- Only an entry no item uses can be deleted; otherwise merge it into another or deactivate it.
create function delete_type(p_id uuid) returns void language plpgsql as $$
declare
  v types;
begin
  select * into v from types where id = p_id for update;
  if not found then raise exception 'That type no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from items where list_key(type) = v.match_key) then
    raise exception '“%” is used by items, so it can’t be deleted. Merge it into another type or deactivate it.', v.name;
  end if;
  delete from types where id = p_id;
end $$;

-- Start the lists from the items already saved (one spelling per entry), then put every item on it.
insert into brands (name, match_key) select distinct on (list_key(brand)) brand, list_key(brand) from items order by list_key(brand), brand;
insert into types (name, match_key) select distinct on (list_key(type)) type, list_key(type) from items order by list_key(type), type;
update items set brand = b.name from brands b where b.match_key = list_key(items.brand) and items.brand <> b.name;
update items set type = t.name from types t where t.match_key = list_key(items.type) and items.type <> t.name;

-- Every item save registers its brand and type. An unknown name is added to the list; a known one (any capitalisation or
-- punctuation) is rewritten to the saved spelling; an inactive one is refused, never switched back on quietly. Only
-- when the item's brand or type actually changes, so an item of a deactivated brand can still be edited.
-- (Named to fire after items_normalize and before items_take_group_marks.)
create function items_register_lists() returns trigger language plpgsql as $$
declare
  b brands;
  t types;
  managing boolean := current_setting('app.managing_lists', true) = 'on';
begin
  if tg_op = 'INSERT' or new.brand is distinct from old.brand then
    select * into b from brands where match_key = list_key(new.brand);
    if not found then
      insert into brands (name, match_key, created_by) values (new.brand, list_key(new.brand), coalesce(acting_user(), new.created_by));
    elsif not b.active and not managing then
      raise exception 'Brand “%” is inactive. Ask an admin to reactivate it.', b.name;
    else
      new.brand := b.name;
    end if;
  end if;
  if tg_op = 'INSERT' or new.type is distinct from old.type then
    select * into t from types where match_key = list_key(new.type);
    if not found then
      insert into types (name, match_key, created_by) values (new.type, list_key(new.type), coalesce(acting_user(), new.created_by));
    elsif not t.active and not managing then
      raise exception 'Type “%” is inactive. Ask an admin to reactivate it.', t.name;
    else
      new.type := t.name;
    end if;
  end if;
  return new;
end $$;
create trigger items_register_lists before insert or update of brand, type on items
  for each row execute function items_register_lists();

commit;
