-- One-time update for releasing several items at once (Release stock's list). Run once in the Supabase SQL editor;
-- schema.sql already has it. Adds a function only: existing stock and history are unchanged.

-- Release stock's list: several items to one department at once, one release entry per line, all saved together or
-- none (a line that fails, e.g. not enough stock, rolls back the rest). p_lines: [{ "unit_id": …, "quantity": … }].
-- Returns the entry ids.
create function release_many(p_department_id uuid, p_lines jsonb, p_note text, p_user uuid)
returns uuid[] language plpgsql as $$
declare
  v_line jsonb;
  v_ids uuid[] := '{}';
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Add at least one item to release.';
  end if;
  for v_line in select value from jsonb_array_elements(p_lines) loop
    v_ids := v_ids || release_stock((v_line ->> 'unit_id')::uuid, (v_line ->> 'quantity')::numeric, p_department_id, p_note, p_user);
  end loop;
  return v_ids;
end $$;
