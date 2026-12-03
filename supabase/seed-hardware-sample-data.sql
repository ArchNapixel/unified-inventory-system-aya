-- Sample data for Hardware. Run once in the Supabase SQL editor, after migrate-hardware.sql. Works on its own or next to
-- the School Supplies and Pharmacy sample data. Everything goes through the app's own functions, so the ledger, balances,
-- Defects, For pick-up and the audit log stay consistent. Acts as the first active admin account (and Hardware's first
-- staff account, if there is one). One transaction: if anything fails, nothing is saved. Undo it with
-- cleanup-hardware-data.sql.
-- Makes: 18 products received at central from two suppliers: nails by the kg, screws and elbows in boxes of pieces, wire
-- by the roll or meter, cement, hollow blocks, rebar, paint, tiles, hand tools, and power tools with serial numbers.
-- Prices, a Hardware catalog, a release of 17 of them (the silicone sealant stays at central), 14 days of sales through
-- Hardware's own Sell (backdated, in Asia/Manila hours) plus staff use of electrical tape, a few LOW products, Defects in
-- every state (waiting, written off, back to supplier, repaired, and a customer's defective return), three For pick-up
-- customers (one partly picked up, one waiting long, one done) and one open stock request.

begin;

-- A merged row's unit ids (same brand + type + unit), oldest item first, as the department page sends them.
create or replace function pg_temp.u(p_brand text, p_type text, p_unit text) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(u.id order by i.created_at, i.product_code), '[]')
  from item_units u join items i on i.id = u.item_id
  where lower(i.brand) = lower(p_brand) and lower(i.type) = lower(p_type) and lower(u.name) = lower(p_unit)
$$;
create or replace function pg_temp.ua(p_brand text, p_type text, p_unit text) returns uuid[] language sql stable as $$
  select array(select jsonb_array_elements_text(pg_temp.u(p_brand, p_type, p_unit)))::uuid[]
$$;
-- A sell-list line: a quantity of a merged row.
create or replace function pg_temp.line(p_brand text, p_type text, p_unit text, p_quantity numeric) returns jsonb language sql stable as $$
  select jsonb_build_object('unit_ids', pg_temp.u(p_brand, p_type, p_unit), 'quantity', p_quantity)
$$;
-- A Supply In line; p_contains + p_inner: what 1 holds ("1 box holds 100 pcs").
create or replace function pg_temp.hw(p_name text, p_code text, p_brand text, p_type text, p_unit text, p_decimals boolean,
  p_contains numeric, p_inner text, p_inner_decimals boolean, p_quantity numeric) returns jsonb language sql stable as $$
  select jsonb_strip_nulls(jsonb_build_object('name', p_name, 'product_code', p_code, 'brand', p_brand, 'type', p_type,
    'unit', p_unit, 'decimals', p_decimals, 'contains', p_contains, 'inner_unit', p_inner, 'inner_decimals', p_inner_decimals,
    'quantity', p_quantity))
$$;
-- p_days ago at p_hour:p_minute, Asia/Manila; never later than a few minutes ago (today's tallies).
create or replace function pg_temp.at(p_days integer, p_hour integer, p_minute integer default 0) returns timestamptz language sql stable as $$
  select least((((now() at time zone 'Asia/Manila')::date - p_days) + make_time(p_hour, p_minute, 0)) at time zone 'Asia/Manila',
    now() - interval '5 minutes')
$$;

do $$
declare
  v_user uuid := (select id from profiles where role = 'admin' and active order by username limit 1);
  v_staff uuid;
  v_dept uuid := (select id from departments where code = 'hardware');
  v_cat uuid;
  v_req uuid;
  v_entry uuid;
  v_pickup uuid;
  d integer;
  c record;
begin
  if v_user is null then raise exception 'No active admin account to record the sample data as.'; end if;
  if v_dept is null then raise exception 'The Hardware department is missing: run migrate-hardware.sql first.'; end if;
  if exists (select 1 from items where product_code = 'HW-NAIL-CM2') or exists (select 1 from stock_entries where department_id = v_dept) then
    raise exception 'Hardware already has data: run cleanup-hardware-data.sql first.';
  end if;
  v_staff := coalesce((select id from profiles where department_id = v_dept and active order by username limit 1), v_user);

  -- ---- Supply In ----
  perform receive_many(jsonb_build_array(
    pg_temp.hw('Common Nail 2 in', 'HW-NAIL-CM2', 'No Brand', 'Common Nail 2 in', 'kg', true, null, null, null, 50),
    pg_temp.hw('Common Nail 3 in', 'HW-NAIL-CM3', 'No Brand', 'Common Nail 3 in', 'kg', true, null, null, null, 40),
    pg_temp.hw('Drywall Screw 1 in', 'HW-SCR-DW1', 'No Brand', 'Drywall Screw 1 in', 'box', false, 100, 'pcs', false, 20),
    pg_temp.hw('Holcim Portland Cement 40kg', 'HW-CEM-HOL', 'Holcim', 'Portland Cement 40kg', 'sack', false, null, null, null, 200),
    pg_temp.hw('Hollow Block 4 in', 'HW-HB-4', 'No Brand', 'Hollow Block 4 in', 'pcs', false, null, null, null, 1500),
    pg_temp.hw('Deformed Bar 10mm x 6m', 'HW-RB-10', 'No Brand', 'Rebar 10mm x 6m', 'pcs', false, null, null, null, 150),
    pg_temp.hw('Armak Electrical Tape', 'HW-TAPE-ELEC', 'Armak', 'Electrical Tape', 'pcs', false, null, null, null, 100),
    pg_temp.hw('Stanley Claw Hammer 16oz', 'HW-HAM-STN16', 'Stanley', 'Claw Hammer 16oz', 'pcs', false, null, null, null, 15),
    pg_temp.hw('Yale Padlock 40mm', 'HW-LOCK-Y40', 'Yale', 'Padlock 40mm', 'pcs', false, null, null, null, 20),
    pg_temp.hw('Pioneer Silicone Sealant Clear', 'HW-SEAL-SIL', 'Pioneer', 'Silicone Sealant Clear', 'pcs', false, null, null, null, 30)
  ), 'Metro Builders Trading', null, v_user);

  perform receive_many(jsonb_build_array(
    pg_temp.hw('Neltex PVC Pipe ½ in', 'HW-PVC-12', 'Neltex', 'PVC Pipe ½ in', 'pcs', false, null, null, null, 60),
    pg_temp.hw('Neltex PVC Elbow ½ in', 'HW-PVC-ELB12', 'Neltex', 'PVC Elbow ½ in', 'box', false, 50, 'pcs', false, 6),
    pg_temp.hw('Phelps Dodge THHN Wire 2.0mm', 'HW-WIRE-THHN2', 'Phelps Dodge', 'THHN Wire 2.0mm', 'roll', false, 150, 'm', true, 6),
    pg_temp.hw('Boysen Permacoat Latex White', 'HW-PNT-PERM-W', 'Boysen', 'Permacoat Latex White', 'gal', false, null, null, null, 24),
    pg_temp.hw('Boysen Quick Drying Enamel Black', 'HW-PNT-QDE-B', 'Boysen', 'Quick Drying Enamel Black', 'gal', false, null, null, null, 12),
    pg_temp.hw('Mariwasa Floor Tile 40x40 Beige', 'HW-TILE-MW40', 'Mariwasa', 'Floor Tile 40x40 Beige', 'box', false, 6, 'pcs', false, 40),
    -- Power tools: tracked by serial number, one each.
    jsonb_build_object('name', 'Makita Cordless Drill', 'product_code', 'HW-DRL-MKT', 'brand', 'Makita', 'type', 'Cordless Drill',
      'unit', 'pcs', 'quantity', 3, 'has_serials', true, 'serials', jsonb_build_array('MKT-HP333-0001', 'MKT-HP333-0002', 'MKT-HP333-0003')),
    jsonb_build_object('name', 'Bosch Angle Grinder 4 in', 'product_code', 'HW-GRD-BSH', 'brand', 'Bosch', 'type', 'Angle Grinder 4 in',
      'unit', 'pcs', 'quantity', 2, 'has_serials', true, 'serials', jsonb_build_array('BSH-GWS-0001', 'BSH-GWS-0002'))
  ), 'BuildRight Supply Co.', null, v_user);

  -- ---- Prices (an admin in Edit item) ----
  for c in select * from (values
    ('HW-NAIL-CM2', 'kg', 85), ('HW-NAIL-CM3', 'kg', 85),
    ('HW-SCR-DW1', 'box', 180), ('HW-SCR-DW1', 'pcs', 2),
    ('HW-CEM-HOL', 'sack', 265), ('HW-HB-4', 'pcs', 16), ('HW-RB-10', 'pcs', 210),
    ('HW-TAPE-ELEC', 'pcs', 35), ('HW-HAM-STN16', 'pcs', 520), ('HW-LOCK-Y40', 'pcs', 450), ('HW-SEAL-SIL', 'pcs', 185),
    ('HW-PVC-12', 'pcs', 95), ('HW-PVC-ELB12', 'box', 450), ('HW-PVC-ELB12', 'pcs', 10),
    ('HW-WIRE-THHN2', 'roll', 2700), ('HW-WIRE-THHN2', 'm', 20),
    ('HW-PNT-PERM-W', 'gal', 780), ('HW-PNT-QDE-B', 'gal', 850),
    ('HW-TILE-MW40', 'box', 520), ('HW-TILE-MW40', 'pcs', 90),
    ('HW-DRL-MKT', 'pcs', 4950), ('HW-GRD-BSH', 'pcs', 3200)
  ) p(code, unit, price) loop
    update item_units set price = c.price
    where lower(name) = c.unit and item_id = (select id from items where product_code = c.code);
  end loop;

  -- Reorder levels (of the bulk unit): these end up LOW after the sales below.
  update items set low_stock_level = 5 where product_code in ('HW-NAIL-CM2', 'HW-PVC-12', 'HW-TILE-MW40');
  update items set low_stock_level = 3 where product_code = 'HW-SCR-DW1';
  update items set low_stock_level = 2 where product_code = 'HW-PNT-QDE-B';
  update items set low_stock_level = 20 where product_code = 'HW-CEM-HOL';

  -- ---- Catalog ----
  for c in select * from (values
    ('Nails & Screws', array['Common Nail 2 in', 'Common Nail 3 in', 'Drywall Screw 1 in']),
    ('Plumbing', array['PVC Pipe ½ in', 'PVC Elbow ½ in']),
    ('Electrical', array['THHN Wire 2.0mm', 'Electrical Tape']),
    ('Cement & Masonry', array['Portland Cement 40kg', 'Hollow Block 4 in', 'Rebar 10mm x 6m']),
    ('Paint & Sealants', array['Permacoat Latex White', 'Quick Drying Enamel Black', 'Silicone Sealant Clear']),
    ('Tiles', array['Floor Tile 40x40 Beige']),
    ('Hand Tools', array['Claw Hammer 16oz', 'Padlock 40mm']),
    ('Power Tools', array['Cordless Drill', 'Angle Grinder 4 in'])
  ) x(name, types) loop
    insert into catalog_categories (department_id, name, created_by) values (v_dept, c.name, v_user) returning id into v_cat;
    perform catalog_save_item(v_dept, null, v_cat, t) from unnest(c.types) t;
  end loop;

  -- ---- Release to Hardware (the silicone sealant stays at central) ----
  perform release_many(v_dept, jsonb_build_array(
    pg_temp.line('No Brand', 'Common Nail 2 in', 'kg', 30),
    pg_temp.line('No Brand', 'Common Nail 3 in', 'kg', 25),
    pg_temp.line('No Brand', 'Drywall Screw 1 in', 'box', 8),
    pg_temp.line('Holcim', 'Portland Cement 40kg', 'sack', 120),
    pg_temp.line('No Brand', 'Hollow Block 4 in', 'pcs', 1000),
    pg_temp.line('No Brand', 'Rebar 10mm x 6m', 'pcs', 100),
    pg_temp.line('Armak', 'Electrical Tape', 'pcs', 40),
    pg_temp.line('Stanley', 'Claw Hammer 16oz', 'pcs', 8),
    pg_temp.line('Yale', 'Padlock 40mm', 'pcs', 10),
    pg_temp.line('Neltex', 'PVC Pipe ½ in', 'pcs', 40),
    pg_temp.line('Neltex', 'PVC Elbow ½ in', 'box', 3),
    pg_temp.line('Phelps Dodge', 'THHN Wire 2.0mm', 'roll', 3),
    pg_temp.line('Boysen', 'Permacoat Latex White', 'gal', 12),
    pg_temp.line('Boysen', 'Quick Drying Enamel Black', 'gal', 6),
    pg_temp.line('Mariwasa', 'Floor Tile 40x40 Beige', 'box', 25),
    jsonb_build_object('serial_ids', (select jsonb_agg(id) from unit_serials where serial like 'MKT-HP333-%' or serial like 'BSH-GWS-%'))
  ), 'Opening stock', v_user);

  -- ---- 14 days of sales (d = days ago): two counters a day; pieces open boxes as needed, nails by the kg, wire by the m ----
  for d in reverse 13..0 loop
    perform hw_sell(v_dept, 'sale', jsonb_build_array(
      pg_temp.line('No Brand', 'Common Nail 2 in', 'kg', 1.5 + (d % 3) * 0.5),
      pg_temp.line('No Brand', 'Common Nail 3 in', 'kg', 1 + (d % 2) * 0.5),
      pg_temp.line('No Brand', 'Drywall Screw 1 in', 'pcs', 25 + (d % 4) * 5),
      pg_temp.line('Holcim', 'Portland Cement 40kg', 'sack', 3 + d % 3),
      pg_temp.line('No Brand', 'Hollow Block 4 in', 'pcs', 40 + (d % 5) * 10)
    ), null, null, null, v_staff, pg_temp.at(d, 8 + d % 3, 20));

    perform hw_sell(v_dept, 'sale', jsonb_build_array(
      pg_temp.line('Neltex', 'PVC Pipe ½ in', 'pcs', 2 + d % 2),
      pg_temp.line('Neltex', 'PVC Elbow ½ in', 'pcs', 6 + d % 3),
      pg_temp.line('Phelps Dodge', 'THHN Wire 2.0mm', 'm', 12.5 + (d % 4) * 2.5),
      pg_temp.line('No Brand', 'Rebar 10mm x 6m', 'pcs', 2 + d % 2)
    ) || case when d % 2 = 0 then jsonb_build_array(
      pg_temp.line('Boysen', 'Permacoat Latex White', 'gal', 1),
      pg_temp.line('Mariwasa', 'Floor Tile 40x40 Beige', 'box', 2)) else '[]'::jsonb end
      || case when d % 3 = 0 then jsonb_build_array(pg_temp.line('Boysen', 'Quick Drying Enamel Black', 'gal', 1)) else '[]'::jsonb end
      || case when d % 4 = 0 then jsonb_build_array(pg_temp.line('Yale', 'Padlock 40mm', 'pcs', 1)) else '[]'::jsonb end
      || case when d % 5 = 0 then jsonb_build_array(pg_temp.line('Stanley', 'Claw Hammer 16oz', 'pcs', 1)) else '[]'::jsonb end,
      null, null, null, v_staff, pg_temp.at(d, 14 + d % 4, 10));

    -- The store uses its own electrical tape for repairs at the counter.
    perform hw_sell(v_dept, 'use', jsonb_build_array(pg_temp.line('Armak', 'Electrical Tape', 'pcs', 1)), 'Counter repairs', null, null, v_staff, pg_temp.at(d, 10));
  end loop;

  -- Power tools sold by serial number; one grinder comes back dead and goes straight to Defects.
  perform hw_sell(v_dept, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', pg_temp.u('Makita', 'Cordless Drill', 'pcs'),
    'serial_ids', (select jsonb_agg(id) from unit_serials where serial = 'MKT-HP333-0001'))), null, null, null, v_staff, pg_temp.at(6, 11));
  perform hw_sell(v_dept, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', pg_temp.u('Bosch', 'Angle Grinder 4 in', 'pcs'),
    'serial_ids', (select jsonb_agg(id) from unit_serials where serial = 'BSH-GWS-0002'))), null, null, null, v_staff, pg_temp.at(5, 15));
  perform hw_sell(v_dept, 'return', jsonb_build_array(jsonb_build_object('unit_ids', pg_temp.u('Bosch', 'Angle Grinder 4 in', 'pcs'),
    'serials', jsonb_build_array('BSH-GWS-0002'), 'defective', true, 'reason', 'Defective from supplier')),
    'Stopped working after two days', null, null, v_staff, pg_temp.at(2, 9, 40));

  -- ---- Defects from the shelf, in every state ----
  perform hw_mark_defective(v_dept, pg_temp.ua('Mariwasa', 'Floor Tile 40x40 Beige', 'box'), 1, null, null, 'Broken', 'stock', v_staff, pg_temp.at(3, 16));
  perform hw_mark_defective(v_dept, pg_temp.ua('Boysen', 'Permacoat Latex White', 'gal'), 1, null, null, 'Damaged in storage', 'stock', v_staff, pg_temp.at(1, 13));
  v_entry := hw_mark_defective(v_dept, pg_temp.ua('Holcim', 'Portland Cement 40kg', 'sack'), 2, null, null, 'Damaged in storage', 'stock', v_staff, pg_temp.at(9, 8));
  perform hw_close_defect((select id from hw_defects where entry_id = v_entry), 'written_off', 'Torn sacks, cement hardened', v_user);
  v_entry := hw_mark_defective(v_dept, pg_temp.ua('Yale', 'Padlock 40mm', 'pcs'), 1, null, null, 'Defective from supplier', 'stock', v_staff, pg_temp.at(8, 10));
  perform hw_close_defect((select id from hw_defects where entry_id = v_entry), 'supplier', 'Sent back with the next delivery', v_user);
  v_entry := hw_mark_defective(v_dept, pg_temp.ua('Stanley', 'Claw Hammer 16oz', 'pcs'), 1, null, null, 'Missing parts', 'stock', v_staff, pg_temp.at(7, 14));
  perform hw_close_defect((select id from hw_defects where entry_id = v_entry), 'repaired', 'Handle wedge replaced', v_staff);

  -- ---- For pick-up: paid now, collected later ----
  -- Juan: three days ago; took all the cement and half the rebar on the first trip.
  perform hw_sell(v_dept, 'sale', jsonb_build_array(
    pg_temp.line('Holcim', 'Portland Cement 40kg', 'sack', 10),
    pg_temp.line('No Brand', 'Rebar 10mm x 6m', 'pcs', 30),
    pg_temp.line('No Brand', 'Hollow Block 4 in', 'pcs', 100)
  ), 'House extension', 'Juan Dela Cruz', '0917 123 4567', v_staff, pg_temp.at(3, 10));
  v_pickup := (select id from hw_pickups where department_id = v_dept and customer = 'Juan Dela Cruz');
  perform hw_pick_up(v_dept, (select l.id from hw_pickup_lines l join item_units u on u.id = l.unit_id where l.pickup_id = v_pickup and lower(u.name) = 'sack'), null, null, v_staff);
  perform hw_pick_up(v_dept, (select l.id from hw_pickup_lines l join items i on i.id = l.item_id where l.pickup_id = v_pickup and lower(i.type) = 'rebar 10mm x 6m'), null, 15, v_staff);
  -- Maria: paid 16 days ago and hasn't come yet (past Settings' 14 days: Waiting long).
  perform hw_sell(v_dept, 'sale', jsonb_build_array(
    pg_temp.line('Holcim', 'Portland Cement 40kg', 'sack', 15),
    pg_temp.line('No Brand', 'Rebar 10mm x 6m', 'pcs', 20)
  ), null, 'Maria Santos', null, v_staff, pg_temp.at(16, 15));
  -- Ramon: picked everything up.
  perform hw_sell(v_dept, 'sale', jsonb_build_array(pg_temp.line('Holcim', 'Portland Cement 40kg', 'sack', 5)),
    null, 'Ramon Garcia', '0928 765 4321', v_staff, pg_temp.at(8, 9));
  perform hw_pick_up(v_dept, null, (select id from hw_pickups where department_id = v_dept and customer = 'Ramon Garcia'), null, v_staff);

  -- ---- An open stock request ----
  insert into stock_requests (department_id, note, created_by)
    values (v_dept, 'Sealant asked for daily; wire running low', v_staff) returning id into v_req;
  insert into stock_request_lines (request_id, brand, type, unit) values
    (v_req, 'Pioneer', 'Silicone Sealant Clear', 'pcs'),
    (v_req, 'Phelps Dodge', 'THHN Wire 2.0mm', 'roll');
end $$;

-- Check: what was made at Hardware.
select
  (select count(*) from items where product_code like 'HW-%') as items,
  (select count(*) from unit_serials where serial like 'MKT-HP333-%' or serial like 'BSH-GWS-%') as serials,
  (select count(*) from stock_entries e join departments d on d.id = e.department_id where d.code = 'hardware' and e.kind = 'sale') as sales,
  (select count(*) from hw_defects f join departments d on d.id = f.department_id where d.code = 'hardware') as defects,
  (select count(*) from hw_pickups p join departments d on d.id = p.department_id where d.code = 'hardware') as pickups,
  (select count(*) from catalog_items c join departments d on d.id = c.department_id where d.code = 'hardware') as catalog_items;

commit;
