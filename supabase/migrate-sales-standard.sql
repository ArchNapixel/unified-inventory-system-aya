-- One-time update: selling and using stock is standard for every department, no longer the 'sales' consideration.
-- Run once in the Supabase SQL editor; schema.sql already has it.
-- Takes 'sales' off every department, narrows the considerations check, and drops the check from the sale functions.

begin;

update departments set considerations = array_remove(considerations, 'sales') where 'sales' = any(considerations);
alter table departments drop constraint departments_considerations_check;
alter table departments add constraint departments_considerations_check
  check (considerations <@ array['expiry', 'lots', 'restricted', 'serials']);

create or replace function record_sale(p_department_id uuid, p_unit_id uuid, p_quantity numeric, p_kind text, p_note text, p_user uuid)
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
  if department_has(p_department_id, 'restricted') and (select restricted from items where id = unit.item_id) and coalesce(trim(p_note), '') = '' then
    raise exception 'Enter a reference (such as a prescription number): % is a restricted item.', (select name from items where id = unit.item_id);
  end if;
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

create or replace function record_sale_fifo(p_department_id uuid, p_unit_ids uuid[], p_quantity numeric, p_kind text, p_note text, p_user uuid)
returns uuid language plpgsql as $$
declare
  v_left numeric := p_quantity;
  v_unit item_units;
  v_have numeric;
  v_take numeric;
  v_entry uuid;
  b record;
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
    perform check_not_serial(v_unit.item_id);
    if department_has(p_department_id, 'restricted') and (select restricted from items where id = v_unit.item_id) and coalesce(trim(p_note), '') = '' then
      raise exception 'Enter a reference (such as a prescription number): % is a restricted item.', (select name from items where id = v_unit.item_id);
    end if;
    if p_kind = 'sale' and v_unit.price is null then
      raise exception '% (%) has no price yet. Ask the owner to set one before selling it.', (select name from items where id = v_unit.item_id), v_unit.name;
    end if;
    for b in select * from take_stock(p_department_id, v_unit.id, v_take) loop
      insert into stock_lines (entry_id, item_id, unit_id, department_id, quantity, price, expires_on, lot_no)
        values (v_entry, v_unit.item_id, v_unit.id, p_department_id, -b.batch_qty, case when p_kind = 'sale' then v_unit.price end, b.batch_expires, b.batch_lot);
    end loop;
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    raise exception 'Not enough stock: only % here.', fmt_qty(p_quantity - v_left);
  end if;
  return v_entry;
end $$;

create or replace function record_sale_serials(p_department_id uuid, p_serial_ids uuid[], p_kind text, p_note text, p_user uuid)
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
  if department_has(p_department_id, 'restricted') and coalesce(trim(p_note), '') = ''
     and exists (select 1 from unit_serials u join items i on i.id = u.item_id where u.id = any(p_serial_ids) and i.restricted) then
    raise exception 'Enter a reference (such as a prescription number): a restricted item is included.';
  end if;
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

commit;
