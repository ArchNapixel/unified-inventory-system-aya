-- One-time update: items get a brand and a type. Items sharing both are one product to departments and share each
-- unit's price and pack contents. New items need both; existing items show "Not ready" until an admin fills them in
-- (Edit item). Run once in the Supabase SQL editor; schema.sql already has it. Stock and history are unchanged.

begin;

alter table items add column brand text, add column type text;
create index items_group_idx on items (lower(brand), lower(type));

-- Every save, from any path: names, brands and types tidied to single spaces and Title Case, product codes uppercase
-- (blank = none).
create or replace function normalize_item() returns trigger language plpgsql as $$
begin
  new.name := title_case(regexp_replace(trim(new.name), '\s+', ' ', 'g'));
  new.product_code := nullif(upper(trim(new.product_code)), '');
  new.brand := nullif(title_case(regexp_replace(trim(new.brand), '\s+', ' ', 'g')), '');
  new.type := nullif(title_case(regexp_replace(trim(new.type), '\s+', ' ', 'g')), '');
  return new;
end $$;

drop trigger items_normalize on items;
create trigger items_normalize before insert or update of name, product_code, brand, type on items
  for each row execute function normalize_item();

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

-- What an item still needs before central can release it, as "the brand and type, the price of pc, what 1 box holds";
-- null = ready. Brand and type are needed so departments merge it with the same product.
-- Every unit needs a price, and every unit but one needs what it holds, so the units form one chain (case → box → pc).
-- The one exempt is the newest unit without contents: usually the smaller unit the admin added last.
-- Same rule as missingSetup in client/src/units.ts.
create or replace function item_setup_missing(p_item_id uuid) returns text language sql stable as $$
  select nullif(concat_ws(', ',
    (select 'the brand and type' from items where id = p_item_id and (brand is null or type is null)),
    (select string_agg('the price of ' || name, ', ' order by created_at) from item_units where item_id = p_item_id and price is null),
    (select string_agg('what 1 ' || name || ' holds', ', ' order by created_at)
       from (select name, created_at from item_units where item_id = p_item_id and contains_unit_id is null
             order by created_at desc offset 1) older)
  ), '')
$$;

drop function receive_stock(uuid, text, text, text, boolean, numeric, text, boolean, numeric, text, text, uuid);

-- Stock arriving at the central inventory. p_item_id null creates the item from p_name, p_product_code, p_brand and
-- p_type (required: they decide which items departments see as one product).
-- A unit the item doesn't have yet is added (p_decimals), unpriced: admins set prices in Edit item.
-- p_inner_unit + p_contains say what 1 of the unit holds ("1 box holds 20 pcs"), from whoever records the delivery;
-- the smaller unit is added if new (p_inner_decimals, unpriced). Contents already set (on this item, or taken from its
-- brand + type group) aren't changed here.
-- Everything saves together or not at all. Returns the entry id.
create function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_brand text, p_type text, p_unit text, p_decimals boolean,
  p_contains numeric, p_inner_unit text, p_inner_decimals boolean,
  p_quantity numeric, p_supplier text, p_note text, p_user uuid
) returns uuid language plpgsql as $$
declare
  v_item uuid := p_item_id;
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
  insert into stock_lines (entry_id, item_id, unit_id, quantity) values (v_entry, v_item, v_unit, p_quantity);
  return v_entry;
end $$;

-- A sale or use on a department's merged row (same brand + type + unit across several items): takes p_quantity from
-- p_unit_ids in the order given (oldest item first) until it's covered, as one entry with a line per unit used. Each
-- sale line records its unit's price (the same across a brand + type group). Admins undo it with reverse_entry.
create function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  v_have numeric;
  v_take numeric;
  v_entry uuid;
begin
  if p_kind is null or p_kind not in ('sale', 'use') then raise exception 'Choose whether this was sold or used.'; end if;
  if p_quantity is null or p_quantity <= 0 then raise exception 'Enter a quantity above 0.'; end if;
  if not exists (select 1 from departments where id = p_department_id) then
    raise exception 'That department no longer exists. Refresh the page and try again.';
  end if;
  insert into stock_entries (kind, department_id, note, created_by)
    values (p_kind, p_department_id, nullif(trim(p_note), ''), p_user) returning id into v_entry;
  for i in 1..coalesce(array_length(p_unit_ids, 1), 0) loop
    exit when v_left <= 0;
    select * into v_unit from item_units where id = p_unit_ids[i];
    if not found then raise exception 'That item no longer exists. Refresh the page and try again.'; end if;
    select coalesce(sum(quantity), 0) into v_have from stock_balances where department_id = p_department_id and unit_id = v_unit.id;
    v_take := least(v_have, v_left);
    continue when v_take <= 0;
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price)
      values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -v_take, case when p_kind = 'sale' then v_unit.price end);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    raise exception 'Not enough stock: only % here.', fmt_qty(p_quantity - v_left);
  end if;
  return v_entry;
end $$;

commit;
