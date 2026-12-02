-- One-time update for releasing by product (brand + type). Run once in the Supabase SQL editor; schema.sql already has it.
-- Adds a function and lets release_many use it: existing stock and history are unchanged.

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
create or replace function release_many(p_department_id uuid, p_lines jsonb, p_note text, p_user uuid)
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
