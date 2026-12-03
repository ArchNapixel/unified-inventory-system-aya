-- Server uses the service role key, so RLS stays on with no public policies.

-- One row per login. Admins manage accounts on the Accounts page (or `npm run create-user` in server/).
create table profiles (
  id uuid primary key references auth.users on delete cascade,
  username text not null unique check (username = lower(username)),
  -- admin: everything · encoder: central stock in and out · department: one department's own page (department_id, below)
  role text not null default 'encoder' check (role in ('admin', 'encoder', 'department')),
  -- Deactivated accounts can't sign in; accounts are never deleted, so the audit history keeps their names.
  active boolean not null default true
);
alter table profiles enable row level security;

-- An item's units, prices and stock live in item_units and stock_balances.
create table items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  product_code text not null unique,  -- decides the item when stock arrives (Add item)
  -- Brand + type ("Faber-Castell", "Dust-Free Eraser"): items sharing both are one product to departments (one row
  -- there) and share each unit's price and pack contents (see share_with_group). Required.
  brand text not null,
  type text not null,
  -- Reorder level: the department LOW tag uses it; null = the low stock level in Settings. A product (brand + type)
  -- uses the lowest level among its items.
  low_stock_level integer check (low_stock_level >= 0),
  -- Stock of this item carries an expiry date (batches, see stock_lines.expires_on). Shared by the brand + type group
  -- (items_take_group_expiry, items_share_expiry). Departments with the 'expiry' consideration show it; others never do.
  has_expiry boolean not null default false,
  -- Restricted (e.g. prescription-only): departments with the 'restricted' consideration show a Restricted tag on it.
  -- A label only: selling it needs nothing extra. Shared by the brand + type group like has_expiry.
  restricted boolean not null default false,
  -- Tracked by serial number: every unit in stock is a unit_serials row (received with its serial, released and sold by
  -- picking serials). Shared by the brand + type group; can't change while the item has stock (items_guard_serials).
  has_serials boolean not null default false,
  created_by uuid references profiles(id),  -- set by the server
  created_at timestamptz not null default now(),
  constraint items_brand_type_check check (trim(brand) <> '' and trim(type) <> '')
);
alter table items enable row level security;
create index items_group_idx on items (lower(brand), lower(type));

-- Title Case that keeps the rest of each word as typed (PVC, iPhone, 750ml): the first letter after a space or
-- punctuation is capitalized. Same rule as titleCase in client/src/spelling.ts.
create function title_case(s text) returns text language plpgsql immutable as $$
declare
  result text := '';
  prev text := ' ';
  ch text;
begin
  for i in 1..coalesce(length(s), 0) loop
    ch := substr(s, i, 1);
    if prev !~ '[[:alnum:]''’]' then ch := upper(ch); end if;
    result := result || ch;
    prev := ch;
  end loop;
  return result;
end $$;

-- Every save, from any path: names, brands and types tidied to single spaces and Title Case, product codes uppercase
-- (blank = none, which the not null on product_code refuses).
create function normalize_item() returns trigger language plpgsql as $$
begin
  new.name := title_case(regexp_replace(trim(new.name), '\s+', ' ', 'g'));
  new.product_code := nullif(upper(trim(new.product_code)), '');
  new.brand := nullif(title_case(regexp_replace(trim(new.brand), '\s+', ' ', 'g')), '');
  new.type := nullif(title_case(regexp_replace(trim(new.type), '\s+', ' ', 'g')), '');
  return new;
end $$;

create trigger items_normalize before insert or update of name, product_code, brand, type on items
  for each row execute function normalize_item();

-- Audit log: every insert/update/delete on audited tables, written by a trigger so no write path can skip it.
create table audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- null = changed outside the app (e.g. SQL editor). Users with history can't be deleted: deactivate them instead.
  user_id uuid references profiles(id),
  action text not null check (action in ('insert', 'update', 'delete')),
  table_name text not null,
  record_id uuid not null,
  before jsonb,
  after jsonb
);
create index audit_log_at_idx on audit_log (at desc);
alter table audit_log enable row level security;

-- The server sends the signed-in user's id as the x-user-id header on every write.
create function log_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE' and old is not distinct from new then return null; end if;
  insert into audit_log (user_id, action, table_name, record_id, before, after)
  values (
    nullif(current_setting('request.headers', true)::json ->> 'x-user-id', '')::uuid,
    lower(tg_op),
    tg_table_name,
    case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  return null;
end $$;

create trigger items_audit after insert or update or delete on items
  for each row execute function log_change();

-- Entries can never be changed or removed, even with the service role key.
create function audit_log_is_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'audit_log is append-only';
end $$;

create trigger audit_log_no_update_delete before update or delete on audit_log
  for each row execute function audit_log_is_append_only();
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function audit_log_is_append_only();

-- Departments that stock is released to. Deactivate instead of deleting once they have releases.
create table departments (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text unique,
  active boolean not null default true,
  -- Opt-in features this business needs; a department without one never sees it. The keys the code knows are listed
  -- in client/src/api.ts (Consideration); add a key to both places together. Set per module by migration.
  --   expiry      expiry dates on stock (items.has_expiry, stock_lines.expires_on)
  --   lots        lot numbers on stock (stock_lines.lot_no)
  --   restricted  restricted items (items.restricted, such as prescription-only medicines) carry a Restricted tag
  --   serials     items tracked by serial number (items.has_serials, unit_serials): serials are picked on release and sale
  --   receiving   stock from central, customer returns and count surpluses wait in Receiving (stock_lines.held) until
  --               the department accepts them with their batches (accept_stock); held stock can't be sold, used or opened
  considerations text[] not null default '{}' check (considerations <@ array['expiry', 'lots', 'restricted', 'serials', 'receiving']),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create unique index departments_name_key on departments (lower(name));
alter table departments enable row level security;
create trigger departments_audit after insert or update or delete on departments
  for each row execute function log_change();

-- Departments are fixed, coded modules (client/src/modules), not added in the app: seed one row per module here.
insert into departments (name, code, considerations) values ('School Supplies', 'school-supplies', '{}');
insert into departments (name, code, considerations) values ('Pharmacy', 'pharmacy', '{expiry,lots,restricted,receiving}');
insert into departments (name, code, considerations) values ('Hardware', 'hardware', '{serials}');

-- Department staff belong to exactly one department; admins and encoders to none.
-- (Added here because profiles is created before departments.)
alter table profiles
  add column department_id uuid references departments(id) on delete restrict,
  add constraint profiles_department_check check ((role = 'department') = (department_id is not null));

-- The units an item comes in, each with its own price: "box" and "pc" of the same pen.
-- The central encoder only adds the bulk unit stock arrives in; how many of a smaller unit one holds
-- ("1 box = 50 pc") is set by an admin at central (contains / contains_unit_id), before a department can open one.
create table item_units (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  contains numeric(14,3) check (contains > 0),
  contains_unit_id uuid,
  decimals boolean not null default false,  -- quantities like 2.5 allowed (kg, L, m); set from Settings when the unit is added
  -- Selling price per unit, set only by admins (the owner). Null = needs a price; unpriced units can't be released.
  price numeric(12,2) check (price >= 0),
  created_at timestamptz not null default now(),
  unique (item_id, id),  -- target of the (item_id, unit_id) foreign keys, so a unit always belongs to the line's item
  foreign key (item_id, contains_unit_id) references item_units (item_id, id),
  check ((contains is null) = (contains_unit_id is null)),
  check (contains_unit_id <> id)
);
create unique index item_units_name_key on item_units (item_id, lower(name));
alter table item_units enable row level security;
create trigger item_units_audit after insert or update or delete on item_units
  for each row execute function log_change();

-- Brand + type groups. Items with the same brand and type are one product: each unit name (box, pcs) has one price
-- and one pack contents across the group. A unit added to a group item takes the group's settings; an admin's change
-- to one item's unit reaches every item in the group; an item that joins a group (brand/type edited) takes its settings.

-- Another item's unit with the same name in this unit's group, preferring one that is priced and has contents.
-- All nulls when the item has no brand/type or no other item in the group has that unit.
create function group_sibling(p_unit_id uuid) returns item_units language sql stable as $$
  select s.* from item_units u
    join items i on i.id = u.item_id
    join items g on g.id <> i.id and lower(g.brand) = lower(i.brand) and lower(g.type) = lower(i.type)
    join item_units s on s.item_id = g.id and lower(s.name) = lower(u.name)
  where u.id = p_unit_id
  order by (s.price is null), (s.contains_unit_id is null), s.created_at
  limit 1
$$;

-- p_item_id's unit named like p_like_unit_id (another item's), added if missing. Its own trigger prices it from the group.
create function group_unit_for(p_item_id uuid, p_like_unit_id uuid) returns uuid language plpgsql as $$
declare
  v_like item_units;
  v_unit uuid;
begin
  select * into v_like from item_units where id = p_like_unit_id;
  select id into v_unit from item_units where item_id = p_item_id and lower(name) = lower(v_like.name);
  if v_unit is null then
    insert into item_units (item_id, name, decimals) values (p_item_id, v_like.name, v_like.decimals) returning id into v_unit;
  end if;
  return v_unit;
end $$;

-- The unit takes its group's price (when the group has one) and pack contents (when set), adding the smaller unit.
-- ponytail: no loop check here; group contents come from one chain already checked when it was set.
create function take_group_settings(p_unit_id uuid) returns void language plpgsql as $$
declare
  v_unit item_units;
  v_sib item_units;
  v_inner uuid;
begin
  v_sib := group_sibling(p_unit_id);
  if v_sib.id is null then return; end if;
  select * into v_unit from item_units where id = p_unit_id;
  if v_sib.contains_unit_id is not null then v_inner := group_unit_for(v_unit.item_id, v_sib.contains_unit_id); end if;
  update item_units set
    price = coalesce(v_sib.price, price),
    contains = case when v_inner is null then contains else v_sib.contains end,
    contains_unit_id = coalesce(v_inner, contains_unit_id)
  where id = p_unit_id;
end $$;

create function unit_joins_group() returns trigger language plpgsql as $$
begin
  perform take_group_settings(new.id);
  return null;
end $$;

create trigger item_units_take_group after insert on item_units
  for each row execute function unit_joins_group();

-- A direct change to a unit's price or contents (Edit item, a delivery's pack contents) goes to the same-named unit of
-- every item in the group. Only for the change itself (trigger depth 1), not the copies it makes.
create function share_with_group() returns trigger language plpgsql as $$
declare
  v_sib record;
begin
  if pg_trigger_depth() > 1 then return null; end if;
  if old.price is not distinct from new.price and old.contains is not distinct from new.contains
     and old.contains_unit_id is not distinct from new.contains_unit_id then return null; end if;
  for v_sib in
    select s.id, s.item_id from items i
      join items g on g.id <> i.id and lower(g.brand) = lower(i.brand) and lower(g.type) = lower(i.type)
      join item_units s on s.item_id = g.id and lower(s.name) = lower(new.name)
    where i.id = new.item_id
  loop
    update item_units set
      price = new.price,
      contains = new.contains,
      contains_unit_id = case when new.contains_unit_id is null then null else group_unit_for(v_sib.item_id, new.contains_unit_id) end
    where id = v_sib.id;
  end loop;
  return null;
end $$;

create trigger item_units_share after update of price, contains, contains_unit_id on item_units
  for each row execute function share_with_group();

-- An item whose brand or type changes takes its new group's settings, unit by unit (largest first, so pack
-- contents add the smaller unit before it is priced).
create function item_joins_group() returns trigger language plpgsql as $$
declare
  v_unit record;
begin
  if old.brand is not distinct from new.brand and old.type is not distinct from new.type then return null; end if;
  for v_unit in select id from item_units where item_id = new.id order by created_at loop
    perform take_group_settings(v_unit.id);
  end loop;
  return null;
end $$;

create trigger items_join_group after update of brand, type on items
  for each row execute function item_joins_group();

-- The marks (has_expiry, restricted) are shared by a brand + type group, like a price: an item that joins a group
-- (new, or brand/type edited) takes the group's marks, and a direct change to a mark reaches the whole group. (Named
-- so it fires after items_normalize, which tidies the brand and type this compares.)
create function item_takes_group_marks() returns trigger language plpgsql as $$
declare
  v_mate items;
begin
  select * into v_mate from items g
    where g.id <> new.id and lower(g.brand) = lower(new.brand) and lower(g.type) = lower(new.type) limit 1;
  if found then
    new.has_expiry := v_mate.has_expiry;
    new.restricted := v_mate.restricted;
    new.has_serials := v_mate.has_serials;
  end if;
  return new;
end $$;
create trigger items_take_group_marks before insert or update of brand, type on items
  for each row execute function item_takes_group_marks();

create function item_shares_marks() returns trigger language plpgsql as $$
begin
  if pg_trigger_depth() > 1 or (old.has_expiry = new.has_expiry and old.restricted = new.restricted and old.has_serials = new.has_serials) then return null; end if;
  update items set has_expiry = new.has_expiry, restricted = new.restricted, has_serials = new.has_serials
    where id <> new.id and lower(brand) = lower(new.brand) and lower(type) = lower(new.type);
  return null;
end $$;
create trigger items_share_marks after update of has_expiry, restricted, has_serials on items
  for each row execute function item_shares_marks();

-- Serial tracking can't be switched on or off (directly, or by joining another brand + type group) while the item has
-- stock: its units would have no serials, or serials with no units. (Named to fire after items_take_group_marks.)
create function item_guards_serials() returns trigger language plpgsql as $$
begin
  if new.has_serials is distinct from old.has_serials and exists (select 1 from stock_balances where item_id = new.id and quantity > 0) then
    raise exception 'Serial tracking can''t change while % has stock. Empty it first.', new.name;
  end if;
  return new;
end $$;
create trigger items_zguard_serials before update of has_serials, brand, type on items
  for each row execute function item_guards_serials();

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
  delete from catalog_items c where c.type_id = s.id
    and exists (select 1 from catalog_items x where x.department_id = c.department_id and x.type_id = t.id);
  update catalog_items set type_id = t.id where type_id = s.id;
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
  if exists (select 1 from catalog_items where type_id = p_id) then
    raise exception '“%” is in a department’s catalog, so it can’t be deleted. Remove it from the catalog first, or merge it.', v.name;
  end if;
  delete from types where id = p_id;
end $$;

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

-- ---- product catalog ----
-- Per department: categories ("Erasers") holding the types the business sells ("Dust-Free Eraser"). A catalog item
-- is a central type, so the department's stock of that type (any brand) shows on it.
create table catalog_categories (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  unique (id, department_id)  -- for catalog_items' composite key
);
create unique index catalog_categories_name_key on catalog_categories (department_id, lower(name));
alter table catalog_categories enable row level security;
create trigger catalog_categories_audit after insert or update or delete on catalog_categories
  for each row execute function log_change();

-- Names tidied like items: single spaces, Title Case.
create function normalize_catalog_category() returns trigger language plpgsql as $$
begin
  new.name := title_case(regexp_replace(trim(new.name), '\s+', ' ', 'g'));
  return new;
end $$;
create trigger catalog_categories_normalize before insert or update of name on catalog_categories
  for each row execute function normalize_catalog_category();

-- One row per type a department sells, filed under one of its own categories (the composite key keeps both in the
-- same department). Deleting a category deletes its catalog items; stock is never touched.
create table catalog_items (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null,
  category_id uuid not null,
  type_id uuid not null references types(id),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  foreign key (category_id, department_id) references catalog_categories (id, department_id) on delete cascade,
  unique (department_id, type_id)
);
alter table catalog_items enable row level security;
create trigger catalog_items_audit after insert or update or delete on catalog_items
  for each row execute function log_change();

-- Adds (p_id null) or changes a catalog item: files type p_type under category p_category. An unknown type name is
-- added to the central type list, as Add item does; an inactive one is refused.
create function catalog_save_item(p_department uuid, p_id uuid, p_category uuid, p_type text) returns uuid
language plpgsql as $$
declare
  v_name text := title_case(regexp_replace(trim(coalesce(p_type, '')), '\s+', ' ', 'g'));
  t types;
  v_id uuid;
  v_cat text;
begin
  if v_name = '' then raise exception 'Enter a type.'; end if;
  if not exists (select 1 from catalog_categories where id = p_category and department_id = p_department) then
    raise exception 'That category no longer exists. Refresh the page and try again.';
  end if;
  select * into t from types where match_key = list_key(v_name);
  if not found then
    insert into types (name, match_key, created_by) values (v_name, list_key(v_name), acting_user()) returning * into t;
  elsif not t.active then
    raise exception 'Type “%” is inactive. Ask an admin to reactivate it.', t.name;
  end if;
  select c.name into v_cat from catalog_items i join catalog_categories c on c.id = i.category_id
    where i.department_id = p_department and i.type_id = t.id and i.id is distinct from p_id;
  if found then raise exception '“%” is already in the catalog, under %.', t.name, v_cat; end if;
  if p_id is null then
    insert into catalog_items (department_id, category_id, type_id, created_by)
      values (p_department, p_category, t.id, acting_user()) returning id into v_id;
  else
    update catalog_items set category_id = p_category, type_id = t.id
      where id = p_id and department_id = p_department returning id into v_id;
    if v_id is null then raise exception 'That catalog item no longer exists. Refresh the page and try again.'; end if;
  end if;
  return v_id;
end $$;

-- Whether a department has a consideration switched on (false for an unknown department).
create function department_has(p_dept uuid, p_key text) returns boolean language sql stable as $$
  select coalesce((select p_key = any(considerations) from departments where id = p_dept), false)
$$;

-- Stock ledger. Every stock change is an entry (one action: a delivery, a release, a reversal) with lines
-- (what it added to or took from each place). Entries and lines are never edited or deleted; mistakes are reversed.
-- Items and departments with ledger lines can't be deleted (on delete restrict), so history stays complete.
create table stock_entries (
  id uuid primary key default gen_random_uuid(),
  -- open: a department opens packs (−1 box, +50 pc), see open_pack below.
  -- sale / use: a department sells stock or uses it up itself, see record_sale below.
  -- adjust: a physical count differed from the record, at central (adjust_stock) or a department
  -- (count_department_stock); note is the reason.
  -- return: a customer brought stock back to a department, see record_return below.
  -- date: a department set or corrected the expiry date of stock it holds (set_expiry)
  -- accept: a department took stock waiting in Receiving into its sellable stock, in batches (accept_stock)
  -- defect / repair: Hardware took stock off its shelf into Defects, or put repaired stock back (hw_defects)
  -- lot: Hardware gave stock on its shelf a lot (hw_set_lot)
  kind text not null check (kind in ('receive', 'release', 'reverse', 'open', 'sale', 'use', 'adjust', 'return', 'date', 'accept', 'defect', 'repair', 'lot')),
  department_id uuid references departments(id) on delete restrict,  -- the department a release (or its reversal) went to
  supplier text,  -- deliveries only
  note text,      -- on a reversal: the reason
  reverses uuid unique references stock_entries(id) on delete restrict,  -- unique: an entry can be reversed only once
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  recorded_at timestamptz,  -- when it was typed in, if it's dated earlier (a backdated tally); null = created_at
  check ((kind = 'reverse') = (reverses is not null)),
  check (kind <> 'reverse' or coalesce(trim(note), '') <> ''),
  check (kind <> 'release' or department_id is not null),
  constraint stock_entries_department_check check (kind not in ('open', 'sale', 'use', 'return', 'accept', 'defect', 'repair', 'lot') or department_id is not null)
);
create index stock_entries_created_at_idx on stock_entries (created_at desc);
create index stock_entries_department_idx on stock_entries (department_id);
alter table stock_entries enable row level security;
create trigger stock_entries_audit after insert on stock_entries
  for each row execute function log_change();

create table stock_lines (
  id bigint generated always as identity primary key,
  entry_id uuid not null references stock_entries(id) on delete restrict,
  item_id uuid not null references items(id) on delete restrict,
  unit_id uuid not null,
  department_id uuid references departments(id) on delete restrict,  -- the place; null = central inventory
  quantity numeric(14,3) not null check (quantity <> 0),             -- + adds stock at the place, − takes it away
  price numeric(12,2) check (price >= 0),  -- sales only: the price per unit when sold, so later price changes don't rewrite it
  -- The batch the line belongs to: the expiry date its stock came in with; null = no date. Stock moves in batches,
  -- earliest expiry first (take_stock); a unit's stock is the sum of its batches.
  expires_on date,
  lot_no text,  -- and the lot number it was delivered under (null = none); the batch is date + lot
  -- Waiting in Receiving at a department with the 'receiving' consideration: there, but not for sale until accepted
  -- (accept_stock). take_stock never takes held stock.
  held boolean not null default false,
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete restrict
);
create index stock_lines_entry_idx on stock_lines (entry_id);
create index stock_lines_item_idx on stock_lines (item_id);
create index stock_lines_department_idx on stock_lines (department_id);
alter table stock_lines enable row level security;

-- Stock on hand per place and unit, kept by the stock_lines trigger. Never below 0.
create table stock_balances (
  id bigint generated always as identity primary key,
  department_id uuid references departments(id) on delete restrict,  -- null = central inventory
  item_id uuid not null references items(id) on delete restrict,
  unit_id uuid not null,
  quantity numeric(14,3) not null default 0 check (quantity >= 0),
  expires_on date,  -- one row per place, unit and batch: expiry date and lot number (see stock_lines)
  lot_no text,
  held boolean not null default false,  -- waiting in Receiving (see stock_lines)
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete restrict,
  unique nulls not distinct (department_id, unit_id, expires_on, lot_no, held)
);
alter table stock_balances enable row level security;

-- "1,250.5": quantities in messages, with comma thousands separators and no trailing zeros.
create function fmt_qty(q numeric) returns text language sql immutable as $$
  select rtrim(to_char(q, 'FM999,999,999,990.999'), '.')
$$;

-- Applies each line to its place's balance. Refuses decimals on whole-number units and stock below 0,
-- which rolls back the whole entry.
create function apply_stock_line() returns trigger language plpgsql as $$
declare
  unit item_units;
  v_current numeric;
begin
  select * into unit from item_units where id = new.unit_id;
  if not unit.decimals and new.quantity <> trunc(new.quantity) then
    raise exception '% can''t be split. Enter a whole number.', unit.name;
  end if;
  select quantity into v_current from stock_balances
    where department_id is not distinct from new.department_id and unit_id = new.unit_id and expires_on is not distinct from new.expires_on and lot_no is not distinct from new.lot_no and held = new.held
    for update;
  if coalesce(v_current, 0) + new.quantity < 0 then
    raise exception 'Not enough stock%: only % % of % at %.',
      case when new.held then ' in Receiving' else '' end, fmt_qty(coalesce(v_current, 0)), unit.name, (select name from items where id = new.item_id),
      coalesce((select name from departments where id = new.department_id), 'the central inventory');
  end if;
  -- Not an upsert: Postgres checks quantity >= 0 on the row an upsert proposes, so every decrease would fail.
  if v_current is null then
    insert into stock_balances (department_id, item_id, unit_id, quantity, expires_on, lot_no, held) values (new.department_id, new.item_id, new.unit_id, new.quantity, new.expires_on, new.lot_no, new.held);
  else
    update stock_balances set quantity = quantity + new.quantity
      where department_id is not distinct from new.department_id and unit_id = new.unit_id and expires_on is not distinct from new.expires_on and lot_no is not distinct from new.lot_no and held = new.held;
  end if;
  return null;
end $$;

create trigger stock_lines_apply after insert on stock_lines
  for each row execute function apply_stock_line();

-- Today in the business's time zone (Settings), so stock expires at local midnight, not UTC's. plpgsql: settings is
-- created further down.
create function business_today() returns date language plpgsql stable as $$
begin
  return (now() at time zone (select time_zone from settings where singleton))::date;
end $$;

-- Where p_quantity of a unit comes from at a place (null = central): its batches (expiry date + lot), earliest expiry
-- first and stock with no date last, one row per batch used. Callers write a negative line per row, so stock with the nearest expiry
-- always leaves first. Stock waiting in Receiving (held) is never taken: every sale, use, opening, count and release
-- goes through here, so this is the one place that keeps it off the shelf. Refuses when the place holds less, like
-- apply_stock_line. p_fresh skips expired batches: sales, use and openings at a department with the 'expiry'
-- consideration, so expired stock never reaches a customer (remove_expired takes it off the shelf instead). Expired is
-- a date before business_today().
create function take_stock(p_dept uuid, p_unit_id uuid, p_quantity numeric, p_fresh boolean default false)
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

-- Ledger rows can never be changed or removed, even with the service role key, except by delete_item (below), which
-- marks its own transaction to remove one item's whole history.
create function ledger_is_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('app.deleting_item', true) = 'on' then return old; end if;
  raise exception '% is append-only: reverse an entry instead of changing it', tg_table_name;
end $$;

create trigger stock_entries_no_update_delete before update or delete on stock_entries
  for each row execute function ledger_is_append_only();
create trigger stock_lines_no_update_delete before update or delete on stock_lines
  for each row execute function ledger_is_append_only();

-- Serial numbers. An item with has_serials has one row per unit in stock; state: 'stock' (at department_id, null =
-- central), 'sold' (sold or used up at department_id), 'defect' (in Hardware's Defects) or 'void' (not in stock: only just created, or its delivery was
-- reversed; receiving it again revives the row). Every change is a row in serial_moves tied to the ledger entry that
-- caused it, so a reversal puts the serial back where it was. The ledger's quantities stay the stock count: the
-- functions below keep both in step, and the plain release and sale functions refuse a serial item.
create table unit_serials (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references items(id) on delete restrict,
  unit_id uuid not null,
  serial text not null check (serial = upper(trim(serial)) and serial <> ''),
  state text not null default 'void' check (state in ('stock', 'sold', 'void', 'defect')),
  department_id uuid references departments(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (item_id, serial),
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete restrict
);
create index unit_serials_place_idx on unit_serials (department_id, state);
alter table unit_serials enable row level security;

create table serial_moves (
  id bigint generated always as identity primary key,
  entry_id uuid not null references stock_entries(id) on delete restrict,
  serial_id uuid not null references unit_serials(id) on delete restrict,
  from_state text not null,
  from_dept uuid references departments(id) on delete restrict,
  to_state text not null,
  to_dept uuid references departments(id) on delete restrict
);
create index serial_moves_entry_idx on serial_moves (entry_id);
alter table serial_moves enable row level security;
create trigger serial_moves_no_update_delete before update or delete on serial_moves
  for each row execute function ledger_is_append_only();

-- Moves one serial to a new state and place, recording it against the ledger entry.
create function serial_move(p_entry uuid, p_serial uuid, p_state text, p_dept uuid) returns void language plpgsql as $$
declare
  s unit_serials;
begin
  select * into s from unit_serials where id = p_serial for update;
  insert into serial_moves (entry_id, serial_id, from_state, from_dept, to_state, to_dept)
    values (p_entry, p_serial, s.state, s.department_id, p_state, p_dept);
  update unit_serials set state = p_state, department_id = p_dept where id = p_serial;
end $$;

-- Refuses a serial item outside the serial functions (they set app.serial_path around their calls).
create function check_not_serial(p_item_id uuid) returns void language plpgsql as $$
begin
  if (select has_serials from items where id = p_item_id) and coalesce(current_setting('app.serial_path', true), '') <> 'on' then
    raise exception '% is tracked by serial number: choose its serial numbers instead.', (select name from items where id = p_item_id);
  end if;
end $$;

-- Admins delete an item for good, history and all: every ledger entry with a line for it (deliveries, releases,
-- openings, sales, use and their reversals), its stock at central and every department, its units, then the item.
-- One transaction. The audit log keeps the item's and units' deletion.
create function delete_item(p_item_id uuid) returns void language plpgsql as $$
declare
  v_entries uuid[];
begin
  if not exists (select 1 from items where id = p_item_id) then
    raise exception 'That item no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(array_agg(distinct entry_id), '{}') into v_entries from stock_lines where item_id = p_item_id;
  perform set_config('app.deleting_item', 'on', true);
  delete from serial_moves where serial_id in (select id from unit_serials where item_id = p_item_id);
  delete from unit_serials where item_id = p_item_id;
  delete from stock_lines where entry_id = any(v_entries);
  delete from stock_entries where id = any(v_entries) and reverses is not null;  -- reversals first: they point at originals
  delete from stock_entries where id = any(v_entries);
  delete from stock_balances where item_id = p_item_id;
  delete from items where id = p_item_id;  -- its units go with it (on delete cascade)
  perform set_config('app.deleting_item', '', true);
end $$;

-- The only ways stock changes. Each runs in one transaction: everything saves or nothing does.
-- p_user is the signed-in user (also sent as x-user-id for the audit log).

-- Stock arriving at the central inventory. p_item_id null creates the item from p_name, p_product_code, p_brand and
-- p_type (required: they decide which items departments see as one product).
-- A unit the item doesn't have yet is added (p_decimals), unpriced: admins set prices in Edit item.
-- p_inner_unit + p_contains say what 1 of the unit holds ("1 box holds 20 pcs"), from whoever records the delivery;
-- the smaller unit is added if new (p_inner_decimals, unpriced). Contents already set (on this item, or taken from its
-- brand + type group) aren't changed here.
-- p_has_expiry true marks the item (and its brand + type group) as one with expiry dates; the mark is never removed
-- here (admins do it in Edit item). An item with the mark needs p_expires_on, which becomes the delivery's batch;
-- for any other item the date is ignored. p_serials: see the serial block below. p_lot_no (optional) is the lot number, stored uppercase, part of the batch.
-- Everything saves together or not at all. Returns the entry id.
create function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_brand text, p_type text, p_unit text, p_decimals boolean,
  p_contains numeric, p_inner_unit text, p_inner_decimals boolean,
  p_quantity numeric, p_supplier text, p_note text, p_user uuid,
  p_has_expiry boolean default null, p_expires_on date default null, p_lot_no text default null,
  p_has_serials boolean default null, p_serials text[] default null
) returns uuid language plpgsql as $$
declare
  v_item uuid := p_item_id;
  v_expiry boolean;
  v_given text[];
  v_serial text;
  v_serial_id uuid;
  v_serial_state text;
  v_unit uuid;
  v_held uuid;
  v_inner uuid;
  v_at uuid;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if v_item is null then
    if coalesce(trim(p_brand), '') = '' or coalesce(trim(p_type), '') = '' then raise exception 'Enter the brand and type.'; end if;
    insert into items (name, product_code, brand, type, created_by) values (p_name, p_product_code, p_brand, p_type, p_user) returning id into v_item;
  end if;
  if p_has_expiry then update items set has_expiry = true where id = v_item and not has_expiry; end if;
  select has_expiry into v_expiry from items where id = v_item;
  if v_expiry and p_expires_on is null then raise exception 'Enter the expiry date.'; end if;
  -- p_has_serials true marks the item (and its group) as tracked by serial number: refused while it has stock. A tracked
  -- item needs one distinct serial number (p_serials, stored uppercase) per unit received.
  if p_has_serials then update items set has_serials = true where id = v_item and not has_serials; end if;
  if (select has_serials from items where id = v_item) then
    v_given := array(select upper(trim(x)) from unnest(coalesce(p_serials, '{}')) x where trim(x) <> '');
    if cardinality(v_given) <> (select count(distinct x) from unnest(v_given) x) then raise exception 'A serial number is listed twice.'; end if;
    if cardinality(v_given) <> p_quantity then
      raise exception 'Enter one serial number for each unit: % units, % serial numbers.', fmt_qty(p_quantity), cardinality(v_given);
    end if;
  end if;
  select id into v_unit from item_units where item_id = v_item and lower(name) = lower(trim(p_unit));
  if v_unit is null then
    insert into item_units (item_id, name, decimals) values (v_item, trim(p_unit), p_decimals) returning id into v_unit;
  end if;
  select contains_unit_id into v_held from item_units where id = v_unit;  -- after the insert: the group may have set it

  if coalesce(trim(p_inner_unit), '') <> '' then
    if v_held is not null then
      raise exception 'What 1 % holds is already set. Ask the owner to change it in Edit item.', trim(p_unit);
    end if;
    if p_contains is null or p_contains <= 0 then
      raise exception 'Enter how many % are in 1 %.', trim(p_inner_unit), trim(p_unit);
    end if;
    if lower(trim(p_inner_unit)) = lower(trim(p_unit)) then
      raise exception 'A % can''t hold itself. Enter the smaller unit inside it.', trim(p_unit);
    end if;
    select id into v_inner from item_units where item_id = v_item and lower(name) = lower(trim(p_inner_unit));
    if v_inner is null then
      insert into item_units (item_id, name, decimals) values (v_item, trim(p_inner_unit), p_inner_decimals) returning id into v_inner;
    end if;
    -- Following the smaller unit's own contents must never lead back here (box → pcs → box).
    v_at := v_inner;
    while v_at is not null loop
      if v_at = v_unit then
        raise exception 'A % can''t hold a %: a % already holds a %.', trim(p_unit), trim(p_inner_unit), trim(p_inner_unit), trim(p_unit);
      end if;
      select contains_unit_id into v_at from item_units where id = v_at;
    end loop;
    update item_units set contains = p_contains, contains_unit_id = v_inner where id = v_unit;
  end if;

  insert into stock_entries (kind, supplier, note, created_by) values ('receive', p_supplier, p_note, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, quantity, expires_on, lot_no)
    values (v_entry, v_item, v_unit, p_quantity, case when v_expiry then p_expires_on end, nullif(upper(trim(p_lot_no)), ''));
  foreach v_serial in array coalesce(v_given, '{}') loop
    select id, state into v_serial_id, v_serial_state from unit_serials where item_id = v_item and serial = v_serial;
    if v_serial_id is not null and v_serial_state <> 'void' then
      raise exception 'Serial number % is already recorded for this item.', v_serial;
    end if;
    if v_serial_id is null then
      insert into unit_serials (item_id, unit_id, serial) values (v_item, v_unit, v_serial) returning id into v_serial_id;
    else
      update unit_serials set unit_id = v_unit where id = v_serial_id;
    end if;
    perform serial_move(v_entry, v_serial_id, 'stock', null);
  end loop;
  return v_entry;
end $$;

-- Supply In's list: several items in one go, one receive entry per line, all saved together or none (a line that fails
-- rolls back the rest, and its message says which line). p_lines: [{ item_id, name, product_code, brand, type, unit, decimals,
-- contains, inner_unit, inner_decimals, quantity, has_expiry, expires_on, lot_no, has_serials, serials }] as receive_stock
-- takes them. A line with no item_id whose product code is already saved (even by an earlier line of this list) adds
-- to that item. Returns the entry ids.
create function receive_many(p_lines jsonb, p_supplier text, p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_n integer := 0;
  v_item uuid;
  v_ids uuid[] := '{}';
  v_state text;
  v_msg text;
  v_detail text;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to receive.';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_n := v_n + 1;
    begin
      v_item := (v_line ->> 'item_id')::uuid;
      if v_item is null then
        select id into v_item from items where upper(product_code) = upper(v_line ->> 'product_code');
      end if;
      v_ids := v_ids || receive_stock(
        v_item, v_line ->> 'name', v_line ->> 'product_code', v_line ->> 'brand', v_line ->> 'type', v_line ->> 'unit',
        coalesce((v_line ->> 'decimals')::boolean, false), (v_line ->> 'contains')::numeric, v_line ->> 'inner_unit',
        coalesce((v_line ->> 'inner_decimals')::boolean, false), (v_line ->> 'quantity')::numeric, p_supplier, p_note, p_user,
        coalesce((v_line ->> 'has_expiry')::boolean, false), (v_line ->> 'expires_on')::date, v_line ->> 'lot_no',
        coalesce((v_line ->> 'has_serials')::boolean, false), array(select jsonb_array_elements_text(v_line -> 'serials')));
    exception when others then
      -- Same error code and detail, with the line number in front, so the server still words it as before.
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
      raise exception using errcode = v_state, message = format('Line %s: %s', v_n, v_msg), detail = v_detail;
    end;
  end loop;
  return v_ids;
end $$;

-- Central inventory → a department, in one unit. Only that unit needs a price: opening packs and selling refuse an
-- unpriced unit themselves, so nothing unpriced reaches a customer.
create function release_stock(p_unit_id uuid, p_quantity numeric, p_department_id uuid, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  dept departments;
  v_entry uuid;
  b record;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  select * into dept from departments where id = p_department_id;
  if not found then raise exception 'That department no longer exists. Refresh the page and try again.'; end if;
  if not dept.active then raise exception 'That department is inactive. Choose another one.'; end if;
  perform check_not_serial(unit.item_id);
  if unit.price is null then
    raise exception '% (%) has no price yet. Set it in Edit item before releasing it.', (select name from items where id = unit.item_id), unit.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('release', p_department_id, p_note, p_user) returning id into v_entry;
  -- Earliest expiry first: a release spanning batches has a pair of lines per batch. A department with 'receiving' gets
  -- it held in Receiving until it accepts it.
  for b in select * from take_stock(null, unit.id, p_quantity) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no, held) values
      (v_entry, unit.item_id, unit.id, null, -b.batch_qty, b.batch_expires, b.batch_lot, false),
      (v_entry, unit.item_id, unit.id, p_department_id, b.batch_qty, b.batch_expires, b.batch_lot, department_has(p_department_id, 'receiving'));
  end loop;
  return v_entry;
end $$;

-- Central → a department for one product: p_unit_ids are the same unit (box) of every item of one brand + type, and
-- p_quantity is drawn from the oldest item first (release_stock's own checks apply to each). One release entry per
-- item drawn from. Returns the entry ids.
create function release_product(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_have numeric;
  v_take numeric;
  v_ids uuid[] := '{}';
  u record;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  for u in
    select iu.id from item_units iu join items i on i.id = iu.item_id
    where iu.id = any(p_unit_ids) order by i.created_at, i.product_code, iu.created_at
  loop
    exit when v_left <= 0;
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id is null and unit_id = u.id;
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
    v_ids := v_ids || release_stock(u.id, v_take, p_department_id, p_note, p_user);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    raise exception 'Not enough stock: only % here.', fmt_qty(p_quantity - v_left);
  end if;
  return v_ids;
end $$;

-- Release stock's list: several lines to one department at once, all saved together or none (a line that fails, e.g.
-- not enough stock, rolls back the rest). p_lines: [{ "unit_ids": […], "quantity": … }] for a product (release_product),
-- [{ "unit_id": …, "quantity": … }] for one unit, or { "serial_ids": [...] } for a serial item (release_serials).
-- Returns the entry ids.
create function release_many(p_department_id uuid, p_lines jsonb, p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_ids uuid[] := '{}';
  v_serials uuid[] := '{}';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to release.';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    if v_line ? 'serial_ids' then
      v_serials := v_serials || array(select jsonb_array_elements_text(v_line -> 'serial_ids'))::uuid[];
    elsif v_line ? 'unit_ids' then
      v_ids := v_ids || release_product(p_department_id, array(select jsonb_array_elements_text(v_line -> 'unit_ids'))::uuid[], (v_line ->> 'quantity')::numeric, p_note, p_user);
    else
      v_ids := v_ids || release_stock((v_line ->> 'unit_id')::uuid, (v_line ->> 'quantity')::numeric, p_department_id, p_note, p_user);
    end if;
  end loop;
  if cardinality(v_serials) > 0 then v_ids := v_ids || release_serials(p_department_id, v_serials, p_note, p_user); end if;
  return v_ids;
end $$;

-- Central → a department for serial items: the chosen serial numbers, one release entry per unit (a normal release, so
-- its readiness and stock checks apply) with the serials moved into the department. The department must track serials.
create function release_serials(p_department_id uuid, p_serial_ids uuid[], p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_ids uuid[] := '{}';
  v_entry uuid;
  v_unit uuid;
  v_serial uuid;
  v_bad text;
begin
  if p_serial_ids is null or cardinality(p_serial_ids) = 0 then raise exception 'Choose at least one serial number.'; end if;
  if not department_has(p_department_id, 'serials') then
    raise exception '% doesn''t track serial numbers. Turn on "Serial numbers" for it first.', (select name from departments where id = p_department_id);
  end if;
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is null) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in the central inventory (it may already be released).', v_bad; end if;
  perform set_config('app.serial_path', 'on', true);
  for v_unit in select distinct unit_id from unit_serials where id = any(p_serial_ids) loop
    v_entry := release_stock(v_unit, (select count(*) from unit_serials where id = any(p_serial_ids) and unit_id = v_unit), p_department_id, p_note, p_user);
    v_ids := v_ids || v_entry;
    for v_serial in select id from unit_serials where id = any(p_serial_ids) and unit_id = v_unit order by serial loop
      perform serial_move(v_entry, v_serial, 'stock', p_department_id);
    end loop;
  end loop;
  perform set_config('app.serial_path', '', true);
  return v_ids;
end $$;

-- Undoes an entry with an opposite one: the same lines with the signs flipped. p_reason is required.
-- Fails (and changes nothing) when the stock is no longer there, e.g. a delivery that was already released.
create function reverse_entry(p_entry_id uuid, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  original stock_entries;
  v_entry uuid;
  m serial_moves;
  s unit_serials;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for reversing this entry.'; end if;
  select * into original from stock_entries where id = p_entry_id;
  if not found then raise exception 'That entry no longer exists. Refresh the page and try again.'; end if;
  if original.kind = 'reverse' then raise exception 'A reversal can''t be reversed. Record a new delivery or release instead.'; end if;
  if exists (select 1 from stock_entries where reverses = p_entry_id) then
    raise exception 'This entry has already been reversed. Refresh the page to see it.';
  end if;
  insert into stock_entries (kind, department_id, note, reverses, created_by)
    values ('reverse', original.department_id, trim(p_reason), original.id, p_user) returning id into v_entry;
  -- Serials go back where the entry took them from, if they are still where it put them.
  for m in select * from serial_moves where entry_id = original.id order by id loop
    select * into s from unit_serials where id = m.serial_id;
    if s.state is distinct from m.to_state or s.department_id is distinct from m.to_dept then
      raise exception 'Serial number % is no longer where this entry put it (it was moved or sold since). Reverse that first.', s.serial;
    end if;
    perform serial_move(v_entry, m.serial_id, m.from_state, m.from_dept);
  end loop;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no, held)
    select v_entry, item_id, unit_id, department_id, -quantity, expires_on, lot_no, held from stock_lines where entry_id = original.id order by id;
  return v_entry;
end $$;

-- A department opens p_count packs of one unit (boxes) into the smaller unit they hold (pc): −p_count box,
-- +the pieces. What a pack holds ("1 box = 50 pc") and the smaller unit's price are set by the admin at central
-- (Edit item) beforehand; until both are set, opening is refused, so pieces never reach a shelf unpriced.
-- p_actual is the count actually found (a short or damaged box): never more than expected, and it needs a p_note when
-- it differs. Returns the entry id.
create function open_pack(p_department_id uuid, p_unit_id uuid, p_count numeric, p_actual numeric, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  inner_unit item_units;
  v_actual numeric;
  v_entry uuid;
  b record;
  v_pieces numeric;
  v_here numeric;
begin
  if p_count is null or p_count <= 0 then raise exception 'Enter how many to open.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if (select has_serials from items where id = unit.item_id) then
    raise exception 'Packs of % can''t be opened: it is tracked by serial number.', (select name from items where id = unit.item_id);
  end if;
  if unit.contains_unit_id is null then
    raise exception 'Ask the owner to set what 1 % holds and its price before opening it.', unit.name;
  end if;
  select * into inner_unit from item_units where id = unit.contains_unit_id;
  if inner_unit.price is null then
    raise exception 'Ask the owner to set the price of a % before opening this %.', inner_unit.name, unit.name;
  end if;

  v_actual := coalesce(p_actual, p_count * unit.contains);
  if v_actual < 0 then raise exception 'The count found can''t be below 0.'; end if;
  if v_actual > p_count * unit.contains then
    raise exception 'The count found can''t be more than the expected %.', fmt_qty(p_count * unit.contains);
  end if;
  if v_actual <> p_count * unit.contains and coalesce(trim(p_note), '') = '' then
    raise exception 'Add a note saying why the count differs from the expected %.', fmt_qty(p_count * unit.contains);
  end if;

  insert into stock_entries (kind, department_id, note, created_by)
    values ('open', p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  -- Packs come from the earliest-expiring batch first, and their pieces keep that batch's expiry date. A short count
  -- (p_actual) comes off the later batches. Expired packs stay shut at a department that tracks expiry: their pieces
  -- couldn't be sold.
  v_pieces := v_actual;
  for b in select * from take_stock(p_department_id, unit.id, p_count, department_has(p_department_id, 'expiry')) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, unit.item_id, unit.id, p_department_id, -b.batch_qty, b.batch_expires, b.batch_lot);
    v_here := least(v_pieces, b.batch_qty * unit.contains);
    if v_here > 0 then
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
        values (v_entry, unit.item_id, inner_unit.id, p_department_id, v_here, b.batch_expires, b.batch_lot);
      v_pieces := v_pieces - v_here;
    end if;
  end loop;
  return v_entry;
end $$;

-- A department sells p_quantity of one unit (p_kind 'sale') or uses it up itself ('use': supplies it consumes, no money).
-- A sale records the unit's central price at that moment on its line, so later price changes don't rewrite it;
-- a unit with no price can't be sold. Admins undo either with reverse_entry. Returns the entry id.
create function record_sale(p_department_id uuid, p_unit_id uuid, p_quantity numeric, p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_price numeric;
  v_entry uuid;
  b record;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  perform check_not_serial(unit.item_id);
  if p_kind = 'sale' then
    v_price := unit.price;
    if v_price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = unit.item_id), unit.name;
    end if;
  end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  for b in select * from take_stock(p_department_id, unit.id, p_quantity) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
      values (v_entry, unit.item_id, unit.id, p_department_id, -b.batch_qty, v_price, b.batch_expires, b.batch_lot);
  end loop;
  return v_entry;
end $$;

-- A sale or use on a department's merged row (same brand + type + unit across several items): takes p_quantity from
-- p_unit_ids in the order given (oldest item first) until it's covered, as one entry with a line per unit used. Each
-- sale line records its unit's price (the same across a brand + type group). When the loose stock here falls short,
-- packs that hold this unit (boxes of these pieces) are opened first, oldest item first, as their own 'open' entries,
-- so a customer can buy pieces from an unopened box. p_at dates a backdated tally (recorded_at keeps when it was typed).
-- Returns the openings' ids, then the sale's. Admins undo it with reverse_entry (staff: reverse_entries, see the server).
-- ponytail: opens one level (box → pc); a case → box → pc chain opens only the box level here.
create function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid, p_at timestamptz default null)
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

-- A customer brings p_quantity back: one 'return' entry adding it to the first of p_unit_ids (the oldest item) at the
-- unit's current price, so the dashboard takes it off the sales. With no expiry date or lot: a department with
-- 'receiving' gets it held in Receiving, where it is checked and dated before it can be sold again.
create function record_return(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_note text, p_user uuid, p_at timestamptz default null)
returns uuid language plpgsql as $$
declare
  v_unit item_units;
  v_entry uuid;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select * into v_unit from item_units where id = p_unit_ids[1];
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  perform check_not_serial(v_unit.item_id);
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values ('return', p_department_id, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, held)
    values (v_entry, v_unit.item_id, v_unit.id, p_department_id, p_quantity, v_unit.price, department_has(p_department_id, 'receiving'));
  return v_entry;
end $$;

-- The Sell tab's list: a department sells (p_kind 'sale'), uses ('use') or takes back ('return') several products at once,
-- one entry per line (so a wrong line is reversed on its own), all saved together or none. p_lines: [{ "unit_ids": [...],
-- "quantity": … }], each line a merged row like record_sale_fifo takes. A line's error names its product. Returns the
-- entry ids in the order they were made (openings before the sale they served).
create function record_sales_many(p_department_id uuid, p_lines jsonb, p_kind text, p_note text, p_user uuid, p_at timestamptz default null)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_units uuid[];
  v_ids uuid[] := '{}';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to the list.';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_units := array(select jsonb_array_elements_text(v_line -> 'unit_ids'))::uuid[];
    begin
      if p_kind = 'return' then
        v_ids := v_ids || record_return(p_department_id, v_units, (v_line ->> 'quantity')::numeric, p_note, p_user, p_at);
      else
        v_ids := v_ids || record_sale_fifo(p_department_id, v_units, (v_line ->> 'quantity')::numeric, p_kind, p_note, p_user, p_at);
      end if;
    exception when raise_exception then
      raise exception '%: %', coalesce((select i.brand || ' ' || i.type || ' (' || u.name || ')' from item_units u join items i on i.id = u.item_id where u.id = v_units[1]), 'A line'), sqlerrm;
    end;
  end loop;
  return v_ids;
end $$;

-- A department dates stock that arrived without an expiry date, or corrects a batch's date: p_quantity of one unit
-- moves from the batch (p_from_expires, p_from_lot; null = none) to (p_expires_on, p_lot_no), as one 'date' entry.
-- Only departments with the 'expiry' consideration; the lot changes only with 'lots' (otherwise it stays). A past date
-- is allowed: expired stock is warn-only. Staff and admins; undone with reverse_entry. Returns the entry id.
create function set_expiry(p_department_id uuid, p_unit_id uuid, p_from_expires date, p_from_lot text, p_quantity numeric,
  p_expires_on date, p_lot_no text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_lot text := case when department_has(p_department_id, 'lots') then nullif(upper(trim(p_lot_no)), '') else p_from_lot end;
  v_have numeric;
  v_entry uuid;
begin
  if not department_has(p_department_id, 'expiry') then raise exception 'This department doesn''t track expiry dates.'; end if;
  if p_expires_on is null then raise exception 'Enter the expiry date.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if p_expires_on = p_from_expires and v_lot is not distinct from p_from_lot then
    raise exception 'That stock already has this expiry date. Nothing to change.';
  end if;
  perform 1 from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on is not distinct from p_from_expires and lot_no is not distinct from p_from_lot and not held
    for update;
  select coalesce(sum(quantity), 0) into v_have from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and expires_on is not distinct from p_from_expires and lot_no is not distinct from p_from_lot and not held;
  if p_quantity > v_have then
    raise exception 'Only % % of that stock here. Refresh the page and try again.', fmt_qty(v_have), unit.name;
  end if;
  insert into stock_entries (kind, department_id, created_by) values ('date', p_department_id, p_user) returning id into v_entry;
  insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no) values
    (v_entry, unit.item_id, unit.id, p_department_id, -p_quantity, p_from_expires, p_from_lot),
    (v_entry, unit.item_id, unit.id, p_department_id, p_quantity, p_expires_on, v_lot);
  return v_entry;
end $$;

-- Expiry tracking's Remove expired: everything left of one expired batch (p_expires_on, p_lot_no) in p_unit_ids (a
-- product code's units: boxes and loose tablets) leaves the department as one 'use' entry noted "Expired, removed from
-- shelf", so it shows in History and staff can undo it like any use. Only departments with 'expiry'; a batch dated
-- today or later is refused. Staff and admins. Returns the entry id.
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

-- A department with 'receiving' accepts stock waiting in Receiving (from central, a customer return or a count surplus)
-- into its sellable stock: p_batches [{ "quantity", "expires_on", "lot_no", "no_expiry" }] of one unit, each its own
-- batch. With 'expiry' a batch needs a date unless no_expiry is true (thermometers); the lot is kept only with 'lots'.
-- Part of what waits may be accepted; the rest keeps waiting. The held stock is taken earliest date first. One 'accept'
-- entry; undone with reverse_entry (staff: their own, for Settings' minutes). Returns the entry id.
create function accept_stock(p_department_id uuid, p_unit_id uuid, p_batches jsonb, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_lots boolean := department_has(p_department_id, 'lots');
  v_batch jsonb;
  v_qty numeric;
  v_total numeric := 0;
  v_have numeric;
  v_left numeric;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if not department_has(p_department_id, 'receiving') then raise exception 'This department doesn''t receive stock through Receiving.'; end if;
  if jsonb_typeof(p_batches) is distinct from 'array' or jsonb_array_length(p_batches) = 0 then raise exception 'Add at least one batch.'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  for v_batch in select value from jsonb_array_elements(p_batches) loop
    v_qty := (v_batch ->> 'quantity')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Enter a quantity above 0 on every batch.'; end if;
    if department_has(p_department_id, 'expiry') and v_batch ->> 'expires_on' is null and not coalesce((v_batch ->> 'no_expiry')::boolean, false) then
      raise exception 'Enter the expiry date of every batch, or tick "Doesn''t expire".';
    end if;
    v_total := v_total + v_qty;
  end loop;
  perform 1 from stock_balances where department_id = p_department_id and unit_id = p_unit_id and held for update;
  select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = p_unit_id and held;
  if v_total > v_have then
    raise exception 'Only % % of % are waiting in Receiving. Refresh the page and try again.', fmt_qty(v_have), unit.name, (select name from items where id = unit.item_id);
  end if;
  insert into stock_entries (kind, department_id, created_by) values ('accept', p_department_id, p_user) returning id into v_entry;
  v_left := v_total;
  for b in select expires_on, lot_no, quantity from stock_balances
    where department_id = p_department_id and unit_id = p_unit_id and held and quantity > 0
    order by expires_on nulls last, lot_no nulls last, id
  loop
    exit when v_left <= 0;
    v_take := least(b.quantity, v_left);
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no, held)
      values (v_entry, unit.item_id, unit.id, p_department_id, -v_take, b.expires_on, b.lot_no, true);
    v_left := v_left - v_take;
  end loop;
  for v_batch in select value from jsonb_array_elements(p_batches) loop
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, unit.item_id, unit.id, p_department_id, (v_batch ->> 'quantity')::numeric,
        case when not coalesce((v_batch ->> 'no_expiry')::boolean, false) then (v_batch ->> 'expires_on')::date end,
        case when v_lots then nullif(upper(trim(v_batch ->> 'lot_no')), '') end);
  end loop;
  return v_entry;
end $$;

-- A physical count at a department of one merged row (p_unit_ids, oldest item first): the difference from the stock on
-- record is saved as an 'adjust' entry with a required p_reason. More than on record goes to the first unit; fewer is
-- taken from the units in order, earliest expiry first. Staff and admins; admins undo it with reverse_entry. Only
-- sellable stock is counted; at a department with 'receiving' the extra waits in Receiving to be dated.
create function count_department_stock(p_department_id uuid, p_unit_ids uuid[], p_counted numeric, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_first item_units;
  v_unit item_units;
  v_current numeric;
  v_left numeric;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for the count.'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the count found (0 or more).'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  select * into v_first from item_units where id = p_unit_ids[1];
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from item_units u join items i on i.id = u.item_id where u.id = any(p_unit_ids) and i.has_serials) then
    raise exception '% is tracked by serial number: its stock changes only with its serial numbers.', (select name from items where id = v_first.item_id);
  end if;
  perform 1 from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held for update;
  select coalesce(sum(quantity), 0) into v_current from stock_balances where department_id = p_department_id and unit_id = any(p_unit_ids) and not held;
  if p_counted = v_current then
    raise exception 'The count matches the % % on record. Nothing to change.', fmt_qty(v_current), v_first.name;
  end if;
  insert into stock_entries (kind, department_id, note, created_by) values ('adjust', p_department_id, trim(p_reason), p_user) returning id into v_entry;
  if p_counted > v_current then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, held)
      values (v_entry, v_first.item_id, v_first.id, p_department_id, p_counted - v_current, department_has(p_department_id, 'receiving'));
  else
    v_left := v_current - p_counted;
    for i in 1..array_length(p_unit_ids, 1) loop
      exit when v_left <= 0;
      select * into v_unit from item_units where id = p_unit_ids[i];
      select coalesce(sum(quantity), 0) into v_take from stock_balances where department_id = p_department_id and unit_id = v_unit.id and not held;
      v_take := least(v_take, v_left);
      continue when v_take <= 0;
      for b in select * from take_stock(p_department_id, v_unit.id, v_take) loop
        insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
          values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, b.batch_expires, b.batch_lot);
      end loop;
      v_left := v_left - v_take;
    end loop;
  end if;
  return v_entry;
end $$;

-- Reverses several entries in one go, last first (a sale before the opening that served it), all or none.
create function reverse_entries(p_ids uuid[], p_reason text, p_user uuid) returns void language plpgsql as $$
begin
  for i in reverse coalesce(array_length(p_ids, 1), 0)..1 loop
    perform reverse_entry(p_ids[i], p_reason, p_user);
  end loop;
end $$;

-- A department sells (p_kind 'sale') or uses ('use') the chosen serial numbers of serial items: one entry, a line per unit
-- (like record_sale), the serials marked sold. Same rule as record_sale: a sale needs a price. Returns the entry id.
create function record_sale_serials(p_department_id uuid, p_serial_ids uuid[], p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_unit item_units;
  v_bad text;
  b record;
  v_serial uuid;
  v_count numeric;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_serial_ids is null or cardinality(p_serial_ids) = 0 then raise exception 'Choose at least one serial number.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_department_id) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  for v_unit in select * from item_units where id in (select unit_id from unit_serials where id = any(p_serial_ids)) loop
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    select count(*) into v_count from unit_serials where id = any(p_serial_ids) and unit_id = v_unit.id;
    for b in select * from take_stock(p_department_id, v_unit.id, v_count) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
  end loop;
  for v_serial in select id from unit_serials where id = any(p_serial_ids) order by serial loop
    perform serial_move(v_entry, v_serial, 'sold', p_department_id);
  end loop;
  return v_entry;
end $$;

-- A physical count at the central inventory: sets one unit's stock to p_counted, recording the difference as an
-- 'adjust' entry (+ or −) with a required p_reason. Admins undo it with reverse_entry. Returns the entry id.
create function adjust_stock(p_unit_id uuid, p_counted numeric, p_reason text, p_user uuid)
returns uuid language plpgsql as $$
declare
  unit item_units;
  v_current numeric;
  v_entry uuid;
  b record;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Enter the reason for the adjustment.'; end if;
  if p_counted is null or p_counted < 0 then raise exception 'Enter the count found (0 or more).'; end if;
  select * into unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  if (select has_serials from items where id = unit.item_id) then
    raise exception '% is tracked by serial number: its stock changes only with its serial numbers.', (select name from items where id = unit.item_id);
  end if;
  perform 1 from stock_balances where department_id is null and unit_id = p_unit_id for update;
  select coalesce(sum(quantity), 0) into v_current from stock_balances where department_id is null and unit_id = p_unit_id;
  if p_counted = v_current then
    raise exception 'The count matches the % % on record. Nothing to adjust.', fmt_qty(v_current), unit.name;
  end if;
  insert into stock_entries (kind, note, created_by) values ('adjust', trim(p_reason), p_user) returning id into v_entry;
  -- More than on record: the extra has no known expiry date. Fewer: taken from the earliest-expiring batches.
  if p_counted > v_current then
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity)
      values (v_entry, unit.item_id, unit.id, null, p_counted - v_current);
  else
    for b in select * from take_stock(null, unit.id, v_current - p_counted) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
        values (v_entry, unit.item_id, unit.id, null, -b.batch_qty, b.batch_expires, b.batch_lot);
    end loop;
  end if;
  return v_entry;
end $$;

-- A department tells central what stock it needs: staff send a list of products (no quantities), which reaches the owner
-- as a notification on the Master Dashboard. Requests never change stock. status: open, seen (the owner marked it read)
-- or cancelled (by the department); done and declined are kept for requests from before requests became notifications.
create table stock_requests (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  note text,
  status text not null default 'open' check (status in ('open', 'seen', 'done', 'declined', 'cancelled')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  closed_by uuid references profiles(id),
  closed_at timestamptz,
  closed_note text,
  check ((status = 'open') = (closed_at is null))
);
create index stock_requests_open_idx on stock_requests (status, created_at desc);
alter table stock_requests enable row level security;

-- One product per line, as departments and Release stock name it: brand + type + unit ("Faber-Castell", "Dust-Free
-- Eraser", "box"), so it matches whichever items (product codes) central has of it when it's filled.
create table stock_request_lines (
  id bigint generated always as identity primary key,
  request_id uuid not null references stock_requests(id) on delete cascade,
  brand text not null,
  type text not null,
  unit text not null,
  quantity numeric(14,3) check (quantity > 0) -- only on requests from before they named products alone
);
create index stock_request_lines_request_idx on stock_request_lines (request_id);
alter table stock_request_lines enable row level security;

-- Pharmacy's customer queue: staff issue numbered tickets, call the next one, and mark it done or skipped. Numbers
-- start again from 1 each day (the day in the counter's time zone). One customer is served at a time per department.
create table queue_tickets (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  day date not null,
  number integer not null check (number > 0),
  customer text, -- optional name, called out with the number
  status text not null default 'waiting' check (status in ('waiting', 'serving', 'done', 'skipped')),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  called_at timestamptz,
  closed_at timestamptz,
  unique (department_id, day, number)
);
alter table queue_tickets enable row level security;

-- A new ticket: the day's next number at this department. Returns the number.
create function issue_ticket(p_department_id uuid, p_customer text, p_tz text, p_user uuid)
returns integer language plpgsql as $$
declare
  v_day date := (now() at time zone p_tz)::date;
  v_number integer;
begin
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  perform pg_advisory_xact_lock(hashtext('queue:' || p_department_id)); -- two counters never get the same number
  select coalesce(max(number), 0) + 1 into v_number from queue_tickets where department_id = p_department_id and day = v_day;
  insert into queue_tickets (department_id, day, number, customer, created_by)
    values (p_department_id, v_day, v_number, nullif(trim(p_customer), ''), p_user);
  return v_number;
end $$;

-- Call next: the ticket being served is done, and today's lowest waiting number is served. Returns its number, or null
-- when no one is waiting.
create function call_next_ticket(p_department_id uuid, p_tz text)
returns integer language plpgsql as $$
declare
  v_number integer;
begin
  perform pg_advisory_xact_lock(hashtext('queue:' || p_department_id));
  update queue_tickets set status = 'done', closed_at = now() where department_id = p_department_id and status = 'serving';
  update queue_tickets set status = 'serving', called_at = now()
    where id = (select id from queue_tickets
                where department_id = p_department_id and day = (now() at time zone p_tz)::date and status = 'waiting'
                order by number limit 1)
    returning number into v_number;
  return v_number;
end $$;
revoke execute on function issue_ticket(uuid, text, text, uuid) from public, anon, authenticated;
revoke execute on function call_next_ticket(uuid, text) from public, anon, authenticated;

-- A department's own values for some Settings (empty = the global one), and Hardware's own settings.
create table department_settings (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null unique references departments(id) on delete cascade,
  -- Overrides of the global Settings; null = use the global value.
  low_stock_level integer check (low_stock_level between 0 and 1000000),
  max_quantity integer check (max_quantity between 1 and 1000000000),
  staff_undo_minutes integer check (staff_undo_minutes between 0 and 1440),
  max_backdate_days integer check (max_backdate_days between 0 and 31),
  -- Hardware: the reasons offered when marking stock defective (null or empty = typed freely), and the days before a
  -- pick-up still waiting gets a "Waiting long" tag.
  defect_reasons text[] check (cardinality(defect_reasons) <= 100 and array_position(defect_reasons, '') is null),
  pickup_wait_days integer check (pickup_wait_days between 1 and 365)
);
alter table department_settings enable row level security;
create trigger department_settings_audit after insert or update or delete on department_settings
  for each row execute function log_change();
insert into department_settings (department_id, defect_reasons, pickup_wait_days)
  select id, array['Broken', 'Damaged in storage', 'Defective from supplier', 'Returned by customer', 'Missing parts'], 14
  from departments where code = 'hardware';

-- Hardware's own tables and functions (client/src/modules/hardware, HARDWAREMODULEROADMAP.md). Stock still moves only
-- through the ledger (stock_entries + stock_lines), so History, counts and Undo stay right; these tables add what the
-- ledger can't say: why stock is in Defects and how it ended, and who has paid stock waiting for pick-up.

-- Defects: stock taken off the shelf (source 'stock') or returned broken by a customer ('return'), by a 'defect' entry
-- (entry_id: its lines are what was taken, its serial_moves the serial numbers). It ends written off, sent back to the
-- supplier, or repaired (a 'repair' entry puts the same stock back). 'undone': its defect entry was reversed.
create table hw_defects (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  entry_id uuid not null unique references stock_entries(id) on delete cascade,  -- cascade: delete_item removes its history
  source text not null check (source in ('stock', 'return')),
  reason text not null check (trim(reason) <> ''),
  status text not null default 'waiting' check (status in ('waiting', 'written_off', 'supplier', 'repaired', 'undone')),
  repair_entry_id uuid unique references stock_entries(id) on delete cascade,
  closed_note text,
  closed_by uuid references profiles(id),
  closed_at timestamptz,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  check ((status in ('waiting', 'undone')) = (closed_at is null)),
  check ((status = 'repaired') = (repair_entry_id is not null))
);
create index hw_defects_department_idx on hw_defects (department_id, status);
alter table hw_defects enable row level security;
create trigger hw_defects_audit after insert or update or delete on hw_defects
  for each row execute function log_change();

-- For pick-up: a customer paid (the sale is recorded at once) and collects later, maybe over several trips. One pick-up
-- per customer and sale list; a line per sale entry with what is still owed (quantity − picked); each trip is a move.
create table hw_pickups (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete restrict,
  customer text not null check (trim(customer) <> ''),
  phone text,
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index hw_pickups_department_idx on hw_pickups (department_id, created_at desc);
alter table hw_pickups enable row level security;
create trigger hw_pickups_audit after insert or update or delete on hw_pickups
  for each row execute function log_change();

create table hw_pickup_lines (
  id uuid primary key default gen_random_uuid(),
  pickup_id uuid not null references hw_pickups(id) on delete cascade,
  entry_id uuid not null unique references stock_entries(id) on delete cascade,  -- the sale
  item_id uuid not null references items(id) on delete cascade,
  unit_id uuid not null,
  quantity numeric(14,3) not null check (quantity > 0),
  picked numeric(14,3) not null default 0 check (picked >= 0 and picked <= quantity),
  cancelled boolean not null default false,  -- its sale was undone
  foreign key (item_id, unit_id) references item_units (item_id, id) on delete cascade
);
create index hw_pickup_lines_pickup_idx on hw_pickup_lines (pickup_id);
alter table hw_pickup_lines enable row level security;
create trigger hw_pickup_lines_audit after insert or update or delete on hw_pickup_lines
  for each row execute function log_change();

create table hw_pickup_moves (
  id uuid primary key default gen_random_uuid(),
  line_id uuid not null references hw_pickup_lines(id) on delete cascade,
  quantity numeric(14,3) not null check (quantity > 0),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now()
);
create index hw_pickup_moves_line_idx on hw_pickup_moves (line_id);
alter table hw_pickup_moves enable row level security;
create trigger hw_pickup_moves_audit after insert or update or delete on hw_pickup_moves
  for each row execute function log_change();

-- Keeps Defects and For pick-up in step when an entry is reversed (Undo, or Reverse in History):
-- a reversed defect entry marks its defect 'undone' (refused once the defect is closed: reopen it first); a reversed
-- repair puts its defect back to waiting; a reversed sale cancels its pick-up line (refused once some was picked up).
create function hw_follow_reversal() returns trigger language plpgsql as $$
declare
  d hw_defects;
  l hw_pickup_lines;
begin
  if new.reverses is null then return null; end if;
  select * into d from hw_defects where entry_id = new.reverses;
  if found then
    if d.status <> 'waiting' then raise exception 'This defect is already closed: reopen it in Defects before undoing it.'; end if;
    update hw_defects set status = 'undone' where id = d.id;
  end if;
  update hw_defects set status = 'waiting', repair_entry_id = null, closed_note = null, closed_by = null, closed_at = null
    where repair_entry_id = new.reverses;
  select * into l from hw_pickup_lines where entry_id = new.reverses;
  if found then
    if l.picked > 0 then raise exception 'Some of this sale was already picked up: undo the pick-ups in For pick-up first.'; end if;
    update hw_pickup_lines set cancelled = true where id = l.id;
  end if;
  return null;
end $$;
create trigger stock_entries_hw_follow after insert on stock_entries
  for each row execute function hw_follow_reversal();

-- Writes the lines that take p_quantity off a department's shelf into entry p_entry: from p_unit_ids in order (a merged
-- row's units, oldest item first), each by batch, from lot p_lot only when given ('' = stock with no lot). p_priced: a sale, each line at its
-- unit's price (refused with no price). Refuses serial items (they go by serial number) and stock that falls short.
create function hw_take(p_entry uuid, p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_lot text, p_priced boolean)
returns void language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  b record;
  v_take numeric;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  for i in 1..coalesce(array_length(p_unit_ids, 1), 0) loop
    exit when v_left <= 0;
    select * into v_unit from item_units where id = p_unit_ids[i];
    if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
    perform check_not_serial(v_unit.item_id);
    for b in select s.expires_on, s.lot_no, s.quantity from stock_balances s
      where s.department_id = p_dept and s.unit_id = v_unit.id and s.quantity > 0 and not s.held
        and (p_lot is null or s.lot_no is not distinct from nullif(p_lot, ''))
      order by s.expires_on nulls last, s.lot_no nulls last, s.id
    loop
      exit when v_left <= 0;
      if p_priced and v_unit.price is null then
        raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
      end if;
      v_take := least(b.quantity, v_left);
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (p_entry, v_unit.item_id, v_unit.id, p_dept, -v_take, case when p_priced then v_unit.price end, b.expires_on, b.lot_no);
      v_left := v_left - v_take;
    end loop;
  end loop;
  if v_left > 0 then
    raise exception 'Not enough stock%: only % here.', case when p_lot = '' then ' without a lot' when p_lot is not null then ' in lot ' || p_lot else '' end, fmt_qty(p_quantity - v_left);
  end if;
end $$;

-- Sells ('sale') or uses ('use') chosen serial numbers: one entry dated p_at (null = now), a line per unit, serials
-- marked sold. Like record_sale_serials, which can't be dated back.
create function hw_sell_serials(p_dept uuid, p_serial_ids uuid[], p_kind text, p_note text, p_user uuid, p_at timestamptz)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_unit item_units;
  v_bad text;
  b record;
  v_serial uuid;
begin
  if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
    raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
  end if;
  select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_dept) limit 1;
  if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values (p_kind, p_dept, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  for v_unit in select * from item_units where id in (select unit_id from unit_serials where id = any(p_serial_ids)) loop
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    for b in select * from take_stock(p_dept, v_unit.id, (select count(*) from unit_serials where id = any(p_serial_ids) and unit_id = v_unit.id)) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_dept, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
  end loop;
  for v_serial in select id from unit_serials where id = any(p_serial_ids) order by serial loop
    perform serial_move(v_entry, v_serial, 'sold', p_dept);
  end loop;
  return v_entry;
end $$;

-- Takes stock off the shelf into Defects: p_quantity from p_unit_ids (in order, from lot p_lot when given), or the
-- serial numbers p_serial_ids (then marked 'defect'). One 'defect' entry (note: the reason) and its hw_defects row.
-- p_source: 'stock' (Mark defective) or 'return' (a customer's defective return). Returns the entry id.
create function hw_mark_defective(p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_serial_ids uuid[], p_lot text,
  p_reason text, p_source text, p_user uuid, p_at timestamptz default null)
returns uuid language plpgsql as $$
declare
  v_entry uuid;
  v_unit item_units;
  v_bad text;
  b record;
  v_serial uuid;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'Choose the reason it''s defective.'; end if;
  if not exists (select 1 from departments where id = p_dept) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
    values ('defect', p_dept, trim(p_reason), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
    returning id into v_entry;
  if coalesce(cardinality(p_serial_ids), 0) > 0 then
    select serial into v_bad from unit_serials where id = any(p_serial_ids) and not (state = 'stock' and department_id is not distinct from p_dept) limit 1;
    if v_bad is not null then raise exception 'Serial number % isn''t in stock here.', v_bad; end if;
    if (select count(*) from unit_serials where id = any(p_serial_ids)) <> (select count(distinct x) from unnest(p_serial_ids) x) then
      raise exception 'A serial number you chose no longer exists. Refresh the page and try again.';
    end if;
    for v_unit in select * from item_units where id in (select unit_id from unit_serials where id = any(p_serial_ids)) loop
      for b in select * from take_stock(p_dept, v_unit.id, (select count(*) from unit_serials where id = any(p_serial_ids) and unit_id = v_unit.id)) loop
        insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
          values (v_entry, v_unit.item_id, v_unit.id, p_dept, -b.batch_qty, b.batch_expires, b.batch_lot);
      end loop;
    end loop;
    for v_serial in select id from unit_serials where id = any(p_serial_ids) order by serial loop
      perform serial_move(v_entry, v_serial, 'defect', p_dept);
    end loop;
  else
    perform hw_take(v_entry, p_dept, p_unit_ids, p_quantity, case when p_lot = '' then '' else nullif(upper(trim(p_lot)), '') end, false);
  end if;
  insert into hw_defects (department_id, entry_id, source, reason, created_by, created_at)
    values (p_dept, v_entry, p_source, trim(p_reason), p_user, coalesce(p_at, now()));
  return v_entry;
end $$;

-- A customer brings stock back: p_quantity of a merged row (record_return, onto its first unit), or the serial
-- numbers typed in p_serials (sold here before; they go back in stock). p_defective: it goes straight on to Defects
-- with p_reason instead of staying on the shelf. Returns the entry ids (the return, then the defect).
create function hw_take_back(p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_serials text[], p_defective boolean,
  p_reason text, p_note text, p_user uuid, p_at timestamptz)
returns uuid[] language plpgsql as $$
declare
  v_entry uuid;
  v_ids uuid[];
  v_serial_ids uuid[] := '{}';
  v_text text;
  s unit_serials;
  v_unit item_units;
begin
  if p_defective and coalesce(trim(p_reason), '') = '' then raise exception 'Choose the reason it''s defective.'; end if;
  if coalesce(cardinality(p_serials), 0) > 0 then
    insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
      values ('return', p_dept, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
      returning id into v_entry;
    for v_text in select distinct upper(trim(x)) from unnest(p_serials) x where trim(x) <> '' loop
      select * into s from unit_serials where serial = v_text and unit_id = any(p_unit_ids);
      if not found then raise exception 'Serial number % isn''t one of these.', v_text; end if;
      if not (s.state = 'sold' and s.department_id is not distinct from p_dept) then
        raise exception 'Serial number % wasn''t sold here.', v_text;
      end if;
      select * into v_unit from item_units where id = s.unit_id;
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price)
        values (v_entry, v_unit.item_id, v_unit.id, p_dept, 1, v_unit.price);
      perform serial_move(v_entry, s.id, 'stock', p_dept);
      v_serial_ids := v_serial_ids || s.id;
    end loop;
    if cardinality(v_serial_ids) = 0 then raise exception 'Type the serial numbers brought back.'; end if;
    v_ids := array[v_entry];
  else
    v_ids := array[record_return(p_dept, p_unit_ids, p_quantity, p_note, p_user, p_at)];
  end if;
  if p_defective then
    v_ids := v_ids || hw_mark_defective(p_dept, p_unit_ids[1:1], p_quantity, v_serial_ids, null, p_reason, 'return', p_user, p_at);
  end if;
  return v_ids;
end $$;

-- Hardware's sell list: sells ('sale'), uses ('use') or takes back ('return') several products at once, all saved or
-- none, one entry per line (openings before the sale they served; a defective return's defect after it). p_lines:
-- [{ unit_ids, quantity, lot?, no_lot?, serial_ids?, serials?, defective?, reason? }]: serial_ids sells chosen serial numbers,
-- lot sells from that lot only and no_lot from stock with none (no packs are opened either way), serials (typed) and defective are for returns. p_customer (a sale
-- only): the customer picks up later, so a pick-up with a line per sold line is made. Returns the entry ids.
create function hw_sell(p_dept uuid, p_kind text, p_lines jsonb, p_note text, p_customer text, p_phone text, p_user uuid, p_at timestamptz default null)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_units uuid[];
  v_serial_ids uuid[];
  v_lot text;
  v_qty numeric;
  v_new uuid[];
  v_ids uuid[] := '{}';
  v_pickup uuid;
  v_entry uuid;
begin
  if p_kind is null or p_kind not in ('sale', 'use', 'return') then raise exception 'Choose whether this was sold, used or returned.'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to the list.';
  end if;
  if p_at > now() then raise exception 'The date can''t be in the future.'; end if;
  if not exists (select 1 from departments where id = p_dept) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  if coalesce(trim(p_customer), '') <> '' then
    if p_kind <> 'sale' then raise exception 'Only a sale can be picked up later.'; end if;
    insert into hw_pickups (department_id, customer, phone, created_by, created_at)
      values (p_dept, trim(p_customer), nullif(trim(p_phone), ''), p_user, coalesce(p_at, now())) returning id into v_pickup;
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_units := array(select jsonb_array_elements_text(coalesce(v_line -> 'unit_ids', '[]')))::uuid[];
    v_serial_ids := array(select jsonb_array_elements_text(coalesce(v_line -> 'serial_ids', '[]')))::uuid[];
    v_lot := case when coalesce((v_line ->> 'no_lot')::boolean, false) then '' else nullif(upper(trim(v_line ->> 'lot')), '') end;
    v_qty := (v_line ->> 'quantity')::numeric;
    begin
      if p_kind = 'return' then
        v_new := hw_take_back(p_dept, v_units, v_qty, array(select jsonb_array_elements_text(coalesce(v_line -> 'serials', '[]'))),
          coalesce((v_line ->> 'defective')::boolean, false), v_line ->> 'reason', p_note, p_user, p_at);
      elsif cardinality(v_serial_ids) > 0 then
        v_new := array[hw_sell_serials(p_dept, v_serial_ids, p_kind, p_note, p_user, p_at)];
      elsif v_lot is not null then
        insert into stock_entries (kind, department_id, note, created_by, created_at, recorded_at)
          values (p_kind, p_dept, nullif(trim(p_note), ''), p_user, coalesce(p_at, now()), case when p_at is not null then now() end)
          returning id into v_entry;
        perform hw_take(v_entry, p_dept, v_units, v_qty, v_lot, p_kind = 'sale');
        v_new := array[v_entry];
      else
        v_new := record_sale_fifo(p_dept, v_units, v_qty, p_kind, p_note, p_user, p_at);
      end if;
    exception when raise_exception then
      raise exception '%: %', coalesce((select i.brand || ' ' || i.type || ' (' || u.name || ')' from item_units u join items i on i.id = u.item_id where u.id = v_units[1]), 'A line'), sqlerrm;
    end;
    v_ids := v_ids || v_new;
    if v_pickup is not null then
      -- The sale is the line's last entry (openings come first); what it took is what the customer collects.
      insert into hw_pickup_lines (pickup_id, entry_id, item_id, unit_id, quantity)
        select v_pickup, v_new[cardinality(v_new)], (array_agg(item_id order by id))[1], (array_agg(unit_id order by id))[1], -sum(quantity)
        from stock_lines where entry_id = v_new[cardinality(v_new)];
    end if;
  end loop;
  return v_ids;
end $$;

-- Hardware's lots (tile shade, paint batch): gives p_quantity of one unit's stock in lot p_from_lot (null = none) the
-- lot p_lot (empty = none), as one 'lot' entry (− old lot, + new lot, same expiry). Undone with reverse_entry.
create function hw_set_lot(p_dept uuid, p_unit_id uuid, p_from_lot text, p_quantity numeric, p_lot text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_lot text := nullif(upper(trim(p_lot)), '');
  v_unit item_units;
  v_left numeric := p_quantity;
  v_take numeric;
  v_entry uuid;
  b record;
begin
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if v_lot is not distinct from p_from_lot then raise exception 'That stock already has this lot.'; end if;
  select * into v_unit from item_units where id = p_unit_id;
  if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
  insert into stock_entries (kind, department_id, created_by) values ('lot', p_dept, p_user) returning id into v_entry;
  for b in select s.expires_on, s.quantity from stock_balances s
    where s.department_id = p_dept and s.unit_id = p_unit_id and s.lot_no is not distinct from p_from_lot and not s.held and s.quantity > 0
    order by s.expires_on nulls last, s.id
  loop
    exit when v_left <= 0;
    v_take := least(b.quantity, v_left);
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      values (v_entry, v_unit.item_id, p_unit_id, p_dept, -v_take, b.expires_on, p_from_lot),
             (v_entry, v_unit.item_id, p_unit_id, p_dept, v_take, b.expires_on, v_lot);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then raise exception 'Not enough stock: only % % here%.', fmt_qty(p_quantity - v_left), v_unit.name, coalesce(' in lot ' || p_from_lot, ' without a lot'); end if;
  return v_entry;
end $$;

-- Closes a waiting defect: 'written_off', 'supplier' (sent back), or 'repaired' (a 'repair' entry puts the same stock,
-- with its lot, and serial numbers back on the shelf). Returns the repair entry's id (null otherwise).
create function hw_close_defect(p_defect uuid, p_status text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  d hw_defects;
  v_entry uuid;
  m serial_moves;
begin
  if p_status is null or p_status not in ('written_off', 'supplier', 'repaired') then raise exception 'Choose how this defect ended.'; end if;
  select * into d from hw_defects where id = p_defect for update;
  if not found or d.status = 'undone' then raise exception 'That defect no longer exists. Refresh the page and try again.'; end if;
  if d.status <> 'waiting' then raise exception 'This defect is already closed. Refresh the page to see it.'; end if;
  if p_status = 'repaired' then
    insert into stock_entries (kind, department_id, note, created_by) values ('repair', d.department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, expires_on, lot_no)
      select v_entry, item_id, unit_id, department_id, -quantity, expires_on, lot_no from stock_lines where entry_id = d.entry_id order by id;
    for m in select * from serial_moves where entry_id = d.entry_id order by id loop
      perform serial_move(v_entry, m.serial_id, 'stock', d.department_id);
    end loop;
  end if;
  update hw_defects set status = p_status, repair_entry_id = v_entry, closed_note = nullif(trim(p_note), ''), closed_by = p_user, closed_at = now()
    where id = d.id;
  return v_entry;
end $$;

-- Reopens a closed defect: back to waiting. A repaired one's repair is reversed (its stock leaves the shelf again, if
-- it's all still there); hw_follow_reversal does the rest.
create function hw_reopen_defect(p_defect uuid, p_user uuid) returns void language plpgsql as $$
declare
  d hw_defects;
begin
  select * into d from hw_defects where id = p_defect for update;
  if not found or d.status = 'undone' then raise exception 'That defect no longer exists. Refresh the page and try again.'; end if;
  if d.status = 'waiting' then raise exception 'This defect is already waiting. Refresh the page to see it.'; end if;
  if d.status = 'repaired' then
    perform reverse_entry(d.repair_entry_id, 'Defect reopened', p_user);
  else
    update hw_defects set status = 'waiting', closed_note = null, closed_by = null, closed_at = null where id = d.id;
  end if;
end $$;

-- A pick-up trip: p_quantity of one line (null = all that's left), or every line of pick-up p_pickup with something left.
-- Returns the moves' ids (for Undo).
create function hw_pick_up(p_dept uuid, p_line uuid, p_pickup uuid, p_quantity numeric, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  l hw_pickup_lines;
  v_qty numeric;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  for l in select pl.* from hw_pickup_lines pl join hw_pickups p on p.id = pl.pickup_id
    where p.department_id = p_dept and not pl.cancelled and pl.picked < pl.quantity
      and (pl.id = p_line or pl.pickup_id = p_pickup)
    order by pl.id for update of pl
  loop
    v_qty := coalesce(p_quantity, l.quantity - l.picked);
    if v_qty <= 0 then raise exception 'Enter a quantity above 0.'; end if;
    if l.picked + v_qty > l.quantity then raise exception 'Only % left to pick up.', fmt_qty(l.quantity - l.picked); end if;
    insert into hw_pickup_moves (line_id, quantity, created_by) values (l.id, v_qty, p_user) returning id into v_id;
    update hw_pickup_lines set picked = picked + v_qty where id = l.id;
    v_ids := v_ids || v_id;
  end loop;
  if cardinality(v_ids) = 0 then raise exception 'Nothing is left to pick up there. Refresh the page to see it.'; end if;
  return v_ids;
end $$;

-- Undoes pick-up trips (a wrong tap): the quantities are owed again.
create function hw_undo_pick_up(p_dept uuid, p_moves uuid[]) returns void language plpgsql as $$
declare
  m hw_pickup_moves;
begin
  for m in select mv.* from hw_pickup_moves mv join hw_pickup_lines pl on pl.id = mv.line_id join hw_pickups p on p.id = pl.pickup_id
    where mv.id = any(p_moves) and p.department_id = p_dept for update of mv
  loop
    update hw_pickup_lines set picked = picked - m.quantity where id = m.line_id;
    delete from hw_pickup_moves where id = m.id;
  end loop;
end $$;

-- Master Dashboard: central stock value and one summary per active department, the same for every department.
-- Stock value is on hand × the unit's current price (unpriced units count as 0). A product is a brand + type, as on
-- the department page; it's low when its largest unit in stock (bulk units first, then by name) is at or under the
-- lowest reorder level among its items, else its department's own low stock level (department_settings), else p_low. Sales (₱ from the price saved on
-- each line, less returns, and how many), uses and the last delivery leave out reversed entries; sales and uses count from p_since.
-- A department with the 'expiry' consideration also gets how many of its products have a batch that is expired
-- (expired) or expires within p_expiry_days (expiring, expired ones included).
-- sales_by_day: sales (less returns) per day in time zone p_tz from p_prev (the previous period's start), for the trend
-- and the comparison; sales_by_hour: the same by hour of the day (0-23) from p_since, for the Today view. central_waiting: each item with stock at central and when it last came in. running_low: each
-- LOW product at a department with what was sold or used of it over the last p_cover_days days, at the line's price
-- (sales) or the unit's current price (uses), and the days its stock lasts at that pace (null = none sold or used).
-- Only the server (service role) may call it.
create function dashboard(p_since timestamptz, p_prev timestamptz, p_tz text, p_low numeric, p_expiry_days integer, p_cover_days integer)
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
      (array_agg(total order by loose, unit))[1] <= coalesce(min(level), (select ds.low_stock_level from department_settings ds where ds.department_id = s.department_id), p_low) as low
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
revoke execute on function dashboard(timestamptz, timestamptz, text, numeric, integer, integer) from public, anon, authenticated;
grant execute on function dashboard(timestamptz, timestamptz, text, numeric, integer, integer) to service_role;

-- App settings: business values (thresholds, limits, lists, defaults, currency) that admins change on the Settings page.
-- Exactly one row. Changes are recorded in the audit log.
create table settings (
  id uuid primary key default gen_random_uuid(),
  singleton boolean not null default true unique check (singleton),
  low_stock_level integer not null default 10 check (low_stock_level >= 0),
  units text[] not null default array['pcs', 'box', 'ream', 'pack', 'bottle', 'set', 'kg', 'L'],
  default_unit text not null default 'box' check (default_unit <> ''),
  default_inner_unit text not null default 'pcs' check (default_inner_unit <> ''),  -- the smaller unit offered in Add items' pack contents
  -- New units with these names allow quantities like 2.5 (matched ignoring case).
  decimal_units text[] not null default array['kg', 'g', 'L', 'mL', 'm', 'cm', 'ft', 'gal'],
  recent_deliveries integer not null default 20 check (recent_deliveries between 1 and 500),
  history_limit integer not null default 500 check (history_limit between 50 and 5000),
  page_size integer not null default 10 check (page_size between 5 and 50),
  min_password_length integer not null default 6 check (min_password_length between 6 and 72),
  -- Hours a sign-in lasts (renewed quietly) before the password is asked again.
  session_hours integer not null default 12 check (session_hours between 1 and 168),
  currency text not null default 'PHP' check (currency ~ '^[A-Z]{3}$'),
  -- Largest amounts one entry accepts (stops typos like 10000 for 100): a quantity in any unit, a price per unit,
  -- and what one pack holds.
  max_quantity integer not null default 1000 check (max_quantity between 1 and 1000000000),
  max_price integer not null default 20000 check (max_price between 1 and 1000000000),
  max_contents integer not null default 1000 check (max_contents between 1 and 1000000),
  -- Longest text each field accepts, in characters.
  max_name_length integer not null default 100 check (max_name_length between 10 and 500),
  max_code_length integer not null default 50 check (max_code_length between 3 and 100),
  max_unit_length integer not null default 20 check (max_unit_length between 2 and 50),
  max_supplier_length integer not null default 100 check (max_supplier_length between 10 and 500),
  max_note_length integer not null default 500 check (max_note_length between 50 and 5000),
  max_search_length integer not null default 100 check (max_search_length between 10 and 500),
  -- Sign-in lockout: this many failed sign-ins or reset-link requests for one login within the minutes below, and
  -- that login waits.
  login_max_attempts integer not null default 3 check (login_max_attempts between 1 and 20),
  login_lockout_minutes integer not null default 15 check (login_lockout_minutes between 1 and 1440),
  -- Master Dashboard department cards: the share (%) of a department's products that are LOW that turns the card amber
  -- (watch), orange (warn) and red (critical). Below the first it's green.
  health_watch_pct integer not null default 50 check (health_watch_pct between 1 and 100),
  health_warn_pct integer not null default 70 check (health_warn_pct between 1 and 100),
  health_critical_pct integer not null default 90 check (health_critical_pct between 1 and 100),
  -- Departments that track expiry dates tag stock expiring within this many days "Expires soon".
  expiry_warn_days integer not null default 30 check (expiry_warn_days between 1 and 365),
  -- Department staff can undo their own sales, uses, returns and openings for this many minutes (0 = never; admins always).
  staff_undo_minutes integer not null default 30 check (staff_undo_minutes between 0 and 1440),
  -- How many days back a department's sale, use or return can be dated (0 = today only).
  max_backdate_days integer not null default 1 check (max_backdate_days between 0 and 31),
  -- Master Dashboard: days of sales and uses that estimate how long a LOW product's stock lasts.
  cover_days integer not null default 30 check (cover_days between 7 and 365),
  -- Pharmacy queue: a ticket waiting longer than this many minutes is tagged "Waiting long".
  queue_wait_minutes integer not null default 15 check (queue_wait_minutes between 1 and 240),
  -- The business's time zone (IANA name): when its day starts, so expired stock stops selling at local midnight.
  time_zone text not null default 'Asia/Manila' check (time_zone <> ''),
  constraint settings_health_order_check check (health_watch_pct < health_warn_pct and health_warn_pct < health_critical_pct)
);
alter table settings enable row level security;
insert into settings default values;
create trigger settings_audit after update on settings
  for each row execute function log_change();

-- Failed sign-ins and reset-link requests, per login (the account's email, or what was typed for an unknown login).
-- Cleared on a successful sign-in; rows older than the lockout window are deleted as new attempts come in.
create table login_attempts (
  id bigint generated always as identity primary key,
  login text not null,
  at timestamptz not null default now()
);
create index login_attempts_login_idx on login_attempts (login, at);
alter table login_attempts enable row level security;

-- Signs a user out everywhere (after a password change): their refresh tokens go with their sessions, and access
-- tokens for a deleted session are refused. Only the server (service role) may call it.
create function end_sessions(p_user uuid) returns void language sql security definer set search_path = '' as $$
  delete from auth.sessions where user_id = p_user;
$$;
revoke execute on function end_sessions(uuid) from public, anon, authenticated;
grant execute on function end_sessions(uuid) to service_role;
