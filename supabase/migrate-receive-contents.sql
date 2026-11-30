-- One-time update: whoever records a delivery also says what 1 of the unit holds ("1 box holds 20 pcs"), and
-- deliveries no longer set prices (admins set them in Edit item). Run once in the Supabase SQL editor; schema.sql
-- already has it. Existing items, units, prices and stock are unchanged.

begin;

drop function receive_stock(uuid, text, text, text, boolean, numeric, numeric, text, text, uuid);

-- Stock arriving at the central inventory. p_item_id null creates the item from p_name and p_product_code.
-- A unit the item doesn't have yet is added (p_decimals), unpriced: admins set prices in Edit item.
-- p_inner_unit + p_contains say what 1 of the unit holds ("1 box holds 20 pcs"), from whoever records the delivery;
-- the smaller unit is added if new (p_inner_decimals, unpriced). Contents already set aren't changed here.
-- Everything saves together or not at all. Returns the entry id.
create function receive_stock(
  p_item_id uuid, p_name text, p_product_code text, p_unit text, p_decimals boolean,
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
    insert into items (name, product_code, created_by) values (p_name, p_product_code, p_user) returning id into v_item;
  end if;
  select id, contains_unit_id into v_unit, v_held from item_units where item_id = v_item and lower(name) = lower(trim(p_unit));
  if v_unit is null then
    insert into item_units (item_id, name, decimals) values (v_item, trim(p_unit), p_decimals) returning id into v_unit;
  end if;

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

commit;
