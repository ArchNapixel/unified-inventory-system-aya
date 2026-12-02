-- One-time update for the Sell tab's list (several products sold or used at once). Run once in the Supabase SQL editor;
-- schema.sql already has it. Adds a function only: existing stock and history are unchanged.

-- The Sell tab's list: a department sells (p_kind 'sale') or uses ('use') several products at once, one entry per line
-- (so a wrong line is reversed on its own), all saved together or none. p_lines: [{ "unit_ids": [...], "quantity": … }],
-- each line a merged row like record_sale_fifo takes. A line's error names its product. Returns the entry ids.
create function record_sales_many(p_department_id uuid, p_lines jsonb, p_kind text, p_note text, p_user uuid)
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
      v_ids := v_ids || record_sale_fifo(p_department_id, v_units, (v_line ->> 'quantity')::numeric, p_kind, p_note, p_user);
    exception when raise_exception then
      raise exception '%: %', coalesce((select i.brand || ' ' || i.type || ' (' || u.name || ')' from item_units u join items i on i.id = u.item_id where u.id = v_units[1]), 'A line'), sqlerrm;
    end;
  end loop;
  return v_ids;
end $$;
