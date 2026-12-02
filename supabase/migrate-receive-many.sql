-- One-time update for receiving a whole delivery at once (Add item's list). Run once in the Supabase SQL editor;
-- schema.sql already has it. Adds a function only: existing stock and history are unchanged.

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
