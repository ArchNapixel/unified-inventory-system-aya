-- Mark defective from the stock with no lot: p_lot '' now means "only stock without a lot" (as no_lot does in hw_sell),
-- instead of any lot. null still means any lot. Run once in the Supabase SQL editor; schema.sql already has it.

begin;

create or replace function hw_mark_defective(p_dept uuid, p_unit_ids uuid[], p_quantity numeric, p_serial_ids uuid[], p_lot text,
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

commit;
