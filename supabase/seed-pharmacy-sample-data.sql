-- Sample data for Pharmacy. Run once in the Supabase SQL editor, after migrate-pharmacy.sql. Works on its own or next to
-- the School Supplies sample data (seed-sample-data.sql). Everything goes through the app's own functions, so the
-- ledger, balances and audit log stay consistent. Acts as the first active admin account. One transaction: if anything
-- fails, nothing is saved.
-- Makes: 15 medicines and supplies received at central from two suppliers (box → tablet/capsule mostly), with expiry
-- dates and lot numbers (one Biogesic batch expiring soon, one Betadine batch already expired), prescription items
-- marked restricted, prices, a Pharmacy catalog, a release of 14 items (Kremil-S stays at central), 14 days of sales
-- (backdated, in Asia/Manila hours) plus staff use of face masks, several LOW products, one open stock request, and today's
-- queue: 5 done, 1 skipped, 1 serving, 2 waiting.

begin;

-- A merged row's unit ids (same brand + type + unit), oldest item first, as the department page sends them.
create or replace function pg_temp.u(p_brand text, p_type text, p_unit text) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(u.id order by i.created_at, i.product_code), '[]')
  from item_units u join items i on i.id = u.item_id
  where lower(i.brand) = lower(p_brand) and lower(i.type) = lower(p_type) and lower(u.name) = lower(p_unit)
$$;

-- A Supply In line with an expiry date `p_days` from today and a lot number.
create or replace function pg_temp.rx(p_name text, p_code text, p_brand text, p_type text, p_unit text, p_contains numeric,
  p_inner text, p_quantity numeric, p_days integer, p_lot text) returns jsonb language sql stable as $$
  select jsonb_strip_nulls(jsonb_build_object('name', p_name, 'product_code', p_code, 'brand', p_brand, 'type', p_type,
    'unit', p_unit, 'contains', p_contains, 'inner_unit', p_inner, 'quantity', p_quantity,
    'has_expiry', true, 'expires_on', current_date + p_days, 'lot_no', p_lot))
$$;

do $$
declare
  v_user uuid := (select id from profiles where role = 'admin' and active order by username limit 1);
  v_staff uuid;
  v_dept uuid := (select id from departments where code = 'pharmacy');
  v_cat uuid;
  v_req uuid;
  v_at timestamptz;
  v_day date := (now() at time zone 'Asia/Manila')::date;
  d integer;
  c record;
begin
  if v_user is null then raise exception 'No active admin account to record the sample data as.'; end if;
  if v_dept is null then raise exception 'The Pharmacy department is missing: run migrate-pharmacy.sql first.'; end if;
  if exists (select 1 from items where product_code = 'BIO-PAR500') or exists (select 1 from stock_entries where department_id = v_dept) then
    raise exception 'Pharmacy already has data: run cleanup-pharmacy-data.sql (or cleanup-test-data.sql) first.';
  end if;
  v_staff := coalesce((select id from profiles where department_id = v_dept and active order by username limit 1), v_user);

  -- ---- Supply In: first delivery (Biogesic's first batch expires soon, so it goes out first) ----
  perform receive_many(jsonb_build_array(
    pg_temp.rx('Biogesic Paracetamol 500mg', 'BIO-PAR500', 'Biogesic', 'Paracetamol 500mg Tablet', 'box', 100, 'tablet', 10, 20, 'BG2311A'),
    pg_temp.rx('Neozep Forte', 'NEO-FORTE', 'Neozep', 'Cold Tablet', 'box', 100, 'tablet', 8, 420, 'NZ2405C'),
    pg_temp.rx('Bioflu', 'BIOFLU', 'Bioflu', 'Flu Tablet', 'box', 100, 'tablet', 8, 380, 'BF2404K'),
    pg_temp.rx('Alaxan FR', 'ALX-FR', 'Alaxan', 'Pain Reliever Capsule', 'box', 100, 'capsule', 6, 300, 'AX2402M'),
    pg_temp.rx('Solmux 500mg', 'SOL-500', 'Solmux', 'Carbocisteine 500mg Capsule', 'box', 100, 'capsule', 6, 450, 'SM2406B'),
    pg_temp.rx('Enervon Multivitamins', 'ENV-MV', 'Enervon', 'Multivitamin Tablet', 'box', 100, 'tablet', 5, 540, 'EV2408D'),
    pg_temp.rx('Ceelin Syrup 120mL', 'CEE-SY120', 'Ceelin', 'Vitamin C Syrup 120mL', 'bottle', null, null, 24, 200, 'CL2403F'),
    pg_temp.rx('Kremil-S', 'KRM-S', 'Kremil-S', 'Antacid Tablet', 'box', 100, 'tablet', 6, 600, 'KS2409A')
  ), 'Unilab Distribution', null, v_user);

  perform receive_many(jsonb_build_array(
    pg_temp.rx('RiteMed Amoxicillin 500mg', 'RM-AMX500', 'RiteMed', 'Amoxicillin 500mg Capsule', 'box', 100, 'capsule', 6, 360, 'RA2405X'),
    pg_temp.rx('RiteMed Losartan 50mg', 'RM-LOS50', 'RiteMed', 'Losartan 50mg Tablet', 'box', 100, 'tablet', 6, 500, 'RL2407Y'),
    pg_temp.rx('RiteMed Metformin 500mg', 'RM-MET500', 'RiteMed', 'Metformin 500mg Tablet', 'box', 100, 'tablet', 6, 480, 'RM2406Z'),
    pg_temp.rx('RiteMed Salbutamol Nebule', 'RM-SAL-NEB', 'RiteMed', 'Salbutamol Nebule', 'box', 20, 'nebule', 10, 270, 'RS2404Q'),
    pg_temp.rx('Betadine Solution 60mL', 'BET-60', 'Betadine', 'Povidone-Iodine Solution 60mL', 'bottle', null, null, 4, -10, 'BT2208E'),
    pg_temp.rx('Band-Aid Strips', 'BA-STRIP', 'Band-Aid', 'Adhesive Bandage', 'box', 100, 'pcs', 5, 900, 'BA2501J'),
    pg_temp.rx('Surgical Face Mask', 'MASK-3PLY', 'No Brand', 'Surgical Face Mask', 'box', 50, 'pcs', 10, 1000, 'FM2412P')
  ), 'MedSource Pharma Trading', null, v_user);

  -- Second deliveries of items already on file (the product code finds them), with later expiry dates and new lots.
  perform receive_many(jsonb_build_array(
    jsonb_build_object('product_code', 'BIO-PAR500', 'unit', 'box', 'quantity', 10, 'has_expiry', true, 'expires_on', current_date + 400, 'lot_no', 'BG2412B'),
    jsonb_build_object('product_code', 'BET-60', 'unit', 'bottle', 'quantity', 12, 'has_expiry', true, 'expires_on', current_date + 500, 'lot_no', 'BT2412F')
  ), 'Unilab Distribution', 'Restock', v_user);

  -- Central doesn't record expiry dates in the app (migrate-central-no-expiry.sql): clear the marks so later deliveries
  -- typed in the app aren't asked for one. The batches above keep their dates.
  update items set has_expiry = false where has_expiry;

  -- Prescription-only medicines carry the Restricted tag at Pharmacy.
  update items set restricted = true where product_code in ('RM-AMX500', 'RM-LOS50', 'RM-MET500', 'RM-SAL-NEB');

  -- ---- Prices (an admin in Edit item) ----
  for c in select * from (values
    ('BIO-PAR500', 'box', 450), ('BIO-PAR500', 'tablet', 5),
    ('NEO-FORTE', 'box', 700), ('NEO-FORTE', 'tablet', 7.5),
    ('BIOFLU', 'box', 900), ('BIOFLU', 'tablet', 10),
    ('ALX-FR', 'box', 900), ('ALX-FR', 'capsule', 10),
    ('SOL-500', 'box', 1100), ('SOL-500', 'capsule', 12),
    ('ENV-MV', 'box', 650), ('ENV-MV', 'tablet', 7),
    ('CEE-SY120', 'bottle', 145),
    ('KRM-S', 'box', 800), ('KRM-S', 'tablet', 9),
    ('RM-AMX500', 'box', 1000), ('RM-AMX500', 'capsule', 12),
    ('RM-LOS50', 'box', 1200), ('RM-LOS50', 'tablet', 14),
    ('RM-MET500', 'box', 500), ('RM-MET500', 'tablet', 6),
    ('RM-SAL-NEB', 'box', 360), ('RM-SAL-NEB', 'nebule', 20),
    ('BET-60', 'bottle', 120),
    ('BA-STRIP', 'box', 250), ('BA-STRIP', 'pcs', 3),
    ('MASK-3PLY', 'box', 150), ('MASK-3PLY', 'pcs', 4)
  ) p(code, unit, price) loop
    update item_units set price = c.price
    where lower(name) = c.unit and item_id = (select id from items where product_code = c.code);
  end loop;

  -- Reorder level 2: a product with 2 or fewer of its bulk unit left at the department is LOW.
  update items set low_stock_level = 2 where product_code in ('BIO-PAR500', 'NEO-FORTE', 'BIOFLU', 'ALX-FR', 'SOL-500', 'ENV-MV',
    'CEE-SY120', 'KRM-S', 'RM-AMX500', 'RM-LOS50', 'RM-MET500', 'RM-SAL-NEB', 'BET-60', 'BA-STRIP', 'MASK-3PLY');

  -- ---- Catalog ----
  for c in select * from (values
    ('Pain & Fever', array['Paracetamol 500mg Tablet', 'Pain Reliever Capsule']),
    ('Cough & Colds', array['Cold Tablet', 'Flu Tablet', 'Carbocisteine 500mg Capsule']),
    ('Prescription', array['Amoxicillin 500mg Capsule', 'Losartan 50mg Tablet', 'Metformin 500mg Tablet', 'Salbutamol Nebule']),
    ('Vitamins', array['Multivitamin Tablet', 'Vitamin C Syrup 120mL']),
    ('Stomach', array['Antacid Tablet']),
    ('First Aid', array['Povidone-Iodine Solution 60mL', 'Adhesive Bandage', 'Surgical Face Mask'])
  ) x(name, types) loop
    insert into catalog_categories (department_id, name, created_by) values (v_dept, c.name, v_user) returning id into v_cat;
    perform catalog_save_item(v_dept, null, v_cat, t) from unnest(c.types) t;
  end loop;

  -- ---- Release to Pharmacy, earliest expiry first (Kremil-S stays at central) ----
  perform release_many(v_dept, jsonb_build_array(
    jsonb_build_object('unit_ids', pg_temp.u('Biogesic', 'Paracetamol 500mg Tablet', 'box'), 'quantity', 6),
    jsonb_build_object('unit_ids', pg_temp.u('Neozep', 'Cold Tablet', 'box'), 'quantity', 4),
    jsonb_build_object('unit_ids', pg_temp.u('Bioflu', 'Flu Tablet', 'box'), 'quantity', 4),
    jsonb_build_object('unit_ids', pg_temp.u('Alaxan', 'Pain Reliever Capsule', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('Solmux', 'Carbocisteine 500mg Capsule', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('Enervon', 'Multivitamin Tablet', 'box'), 'quantity', 2),
    jsonb_build_object('unit_ids', pg_temp.u('Ceelin', 'Vitamin C Syrup 120mL', 'bottle'), 'quantity', 8),
    jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Amoxicillin 500mg Capsule', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Losartan 50mg Tablet', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Metformin 500mg Tablet', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Salbutamol Nebule', 'box'), 'quantity', 4),
    jsonb_build_object('unit_ids', pg_temp.u('Betadine', 'Povidone-Iodine Solution 60mL', 'bottle'), 'quantity', 6),
    jsonb_build_object('unit_ids', pg_temp.u('Band-Aid', 'Adhesive Bandage', 'box'), 'quantity', 2),
    jsonb_build_object('unit_ids', pg_temp.u('No Brand', 'Surgical Face Mask', 'box'), 'quantity', 4)
  ), 'Opening stock', v_user);

  -- ---- Pharmacy accepts the release from Receiving, keeping each batch's expiry date and lot ----
  for c in select unit_id, jsonb_agg(jsonb_build_object('quantity', quantity, 'expires_on', expires_on,
      'lot_no', lot_no, 'no_expiry', expires_on is null) order by expires_on, lot_no) as batches
    from stock_balances where department_id = v_dept and held and quantity > 0 group by unit_id
  loop
    perform accept_stock(v_dept, c.unit_id, c.batches, v_staff);
  end loop;

  -- ---- Sales and use: two counters a day for 14 days (d = days ago), boxes opened as tablets run out ----
  for d in reverse 13..0 loop
    -- Morning counter
    v_at := case when d = 0 then now() - interval '3 hours'
      else ((v_day - d) + make_time(8 + d % 3, 20, 0)) at time zone 'Asia/Manila' end;
    perform record_sales_many(v_dept, jsonb_build_array(
      jsonb_build_object('unit_ids', pg_temp.u('Biogesic', 'Paracetamol 500mg Tablet', 'tablet'), 'quantity', 20 + d % 5),
      jsonb_build_object('unit_ids', pg_temp.u('Neozep', 'Cold Tablet', 'tablet'), 'quantity', 10 + d % 4),
      jsonb_build_object('unit_ids', pg_temp.u('Alaxan', 'Pain Reliever Capsule', 'capsule'), 'quantity', 6 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Amoxicillin 500mg Capsule', 'capsule'), 'quantity', 14 + d % 7),
      jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Losartan 50mg Tablet', 'tablet'), 'quantity', 7 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('No Brand', 'Surgical Face Mask', 'pcs'), 'quantity', 5 + d % 4)
    ), 'sale', null, v_staff, v_at);

    -- Afternoon counter
    v_at := case when d = 0 then now() - interval '30 minutes'
      else ((v_day - d) + make_time(14 + d % 4, 10, 0)) at time zone 'Asia/Manila' end;
    perform record_sales_many(v_dept, jsonb_build_array(
      jsonb_build_object('unit_ids', pg_temp.u('Bioflu', 'Flu Tablet', 'tablet'), 'quantity', 8 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('Solmux', 'Carbocisteine 500mg Capsule', 'capsule'), 'quantity', 6 + d % 4),
      jsonb_build_object('unit_ids', pg_temp.u('Enervon', 'Multivitamin Tablet', 'tablet'), 'quantity', 5 + d % 2),
      jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Metformin 500mg Tablet', 'tablet'), 'quantity', 10 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('RiteMed', 'Salbutamol Nebule', 'nebule'), 'quantity', 3 + d % 2),
      jsonb_build_object('unit_ids', pg_temp.u('Band-Aid', 'Adhesive Bandage', 'pcs'), 'quantity', 4 + d % 3)
    ) || case when d % 2 = 0  -- Ceelin sells every other day until 1 bottle is left (LOW)
      then jsonb_build_array(jsonb_build_object('unit_ids', pg_temp.u('Ceelin', 'Vitamin C Syrup 120mL', 'bottle'), 'quantity', 1))
      else '[]'::jsonb end
      || case when d % 7 = 0  -- Betadine sells twice from the fresh bottles: expired stock is never sold, so the 4 expired ones stay for Expiry tracking
      then jsonb_build_array(jsonb_build_object('unit_ids', pg_temp.u('Betadine', 'Povidone-Iodine Solution 60mL', 'bottle'), 'quantity', 1))
      else '[]'::jsonb end, 'sale', null, v_staff, v_at);

    -- Staff wear masks at the counter.
    perform record_sales_many(v_dept, jsonb_build_array(
      jsonb_build_object('unit_ids', pg_temp.u('No Brand', 'Surgical Face Mask', 'pcs'), 'quantity', 2)
    ), 'use', 'Counter staff', v_staff, v_at - interval '4 hours');
  end loop;

  -- ---- An open stock request from the pharmacy ----
  insert into stock_requests (department_id, note, created_by)
    values (v_dept, 'Syrup and paracetamol running low', v_staff) returning id into v_req;
  insert into stock_request_lines (request_id, brand, type, unit) values
    (v_req, 'Ceelin', 'Vitamin C Syrup 120mL', 'bottle'),
    (v_req, 'Biogesic', 'Paracetamol 500mg Tablet', 'box'),
    (v_req, 'Kremil-S', 'Antacid Tablet', 'box');

  -- ---- Today's queue (Asia/Manila day): 5 done, #6 skipped, #7 serving, #8 and #9 waiting ----
  insert into queue_tickets (department_id, day, number, customer, status, created_by, created_at, called_at, closed_at)
  select v_dept, v_day, n,
    (array['Maria Santos', null, 'Jose Reyes', null, 'Ana Cruz', null, 'Ramon Garcia', null, 'Liza Mendoza'])[n],
    case when n <= 5 then 'done' when n = 6 then 'skipped' when n = 7 then 'serving' else 'waiting' end,
    v_staff,
    now() - make_interval(mins => 100 - n * 10),
    case when n <= 7 then now() - make_interval(mins => 95 - n * 10) end,
    case when n <= 6 then now() - make_interval(mins => 88 - n * 10) end
  from generate_series(1, 9) n;
end $$;

-- Check: what was made at Pharmacy.
select
  (select count(*) from items where product_code in ('BIO-PAR500', 'NEO-FORTE', 'BIOFLU', 'ALX-FR', 'SOL-500', 'ENV-MV', 'CEE-SY120',
    'KRM-S', 'RM-AMX500', 'RM-LOS50', 'RM-MET500', 'RM-SAL-NEB', 'BET-60', 'BA-STRIP', 'MASK-3PLY')) as items,
  (select count(*) from items where restricted) as restricted_items,
  (select count(*) from stock_entries e join departments d on d.id = e.department_id where d.code = 'pharmacy' and e.kind = 'sale') as sales,
  (select count(*) from stock_balances b join departments d on d.id = b.department_id where d.code = 'pharmacy' and b.expires_on < current_date) as expired_batches,
  (select count(*) from catalog_items c join departments d on d.id = c.department_id where d.code = 'pharmacy') as catalog_items,
  (select count(*) from queue_tickets) as queue_tickets;

commit;
