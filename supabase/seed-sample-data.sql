-- Sample data for School Supplies. Run once in the Supabase SQL editor, on an empty database (after
-- cleanup-test-data.sql). Everything goes through the app's own functions, so the ledger, balances and audit log stay
-- consistent. Acts as the first active admin account. One transaction: if anything fails, nothing is saved.
-- Makes: 15 items received at central from two suppliers (box → pcs mostly; two Panda pens form one brand + type group),
-- prices, a School Supplies catalog, a release of 13 items, 14 days of sales and uses (backdated, in Asia/Manila hours)
-- plus some today and one return, a few LOW products, 2 items left only at central, and one open stock request.

begin;

-- A merged row's unit ids (same brand + type + unit), oldest item first, as the department page sends them.
create function pg_temp.u(p_brand text, p_type text, p_unit text) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(u.id order by i.created_at, i.product_code), '[]')
  from item_units u join items i on i.id = u.item_id
  where lower(i.brand) = lower(p_brand) and lower(i.type) = lower(p_type) and lower(u.name) = lower(p_unit)
$$;

do $$
declare
  v_user uuid := (select id from profiles where role = 'admin' and active order by username limit 1);
  v_staff uuid;
  v_dept uuid := (select id from departments where code = 'school-supplies');
  v_cat uuid;
  v_req uuid;
  v_at timestamptz;
  d integer;
  c record;
begin
  if v_user is null then raise exception 'No active admin account to record the sample data as.'; end if;
  if v_dept is null then raise exception 'The School Supplies department is missing.'; end if;
  if exists (select 1 from items) then raise exception 'Items already exist: run cleanup-test-data.sql first.'; end if;
  v_staff := coalesce((select id from profiles where department_id = v_dept and active order by username limit 1), v_user);

  -- ---- Supply In: first delivery ----
  -- A second item of a brand + type group (Panda Blue) takes the group's pack contents, so it doesn't repeat them.
  perform receive_many($j$[
    {"name": "Pilot G-Tech Black 0.4", "product_code": "PIL-GT04-BK", "brand": "Pilot", "type": "Gel Pen", "unit": "box", "contains": 12, "inner_unit": "pcs", "quantity": 20},
    {"name": "Panda Ballpen Black", "product_code": "PAN-BP-BK", "brand": "Panda", "type": "Ballpoint Pen", "unit": "box", "contains": 50, "inner_unit": "pcs", "quantity": 15},
    {"name": "Panda Ballpen Blue", "product_code": "PAN-BP-BL", "brand": "Panda", "type": "Ballpoint Pen", "unit": "box", "quantity": 12},
    {"name": "Mongol Pencil No. 2", "product_code": "MON-P2", "brand": "Mongol", "type": "Pencil", "unit": "box", "contains": 12, "inner_unit": "pcs", "quantity": 20},
    {"name": "Faber-Castell Dust-Free Eraser", "product_code": "FC-ERS-DF", "brand": "Faber-Castell", "type": "Dust-Free Eraser", "unit": "box", "contains": 20, "inner_unit": "pcs", "quantity": 10},
    {"name": "Stabilo Boss Highlighter Yellow", "product_code": "STB-HL-YL", "brand": "Stabilo", "type": "Highlighter", "unit": "box", "contains": 10, "inner_unit": "pcs", "quantity": 6},
    {"name": "Kokuyo Correction Tape", "product_code": "KOK-CT", "brand": "Kokuyo", "type": "Correction Tape", "unit": "box", "contains": 10, "inner_unit": "pcs", "quantity": 6},
    {"name": "Maped Scissors 13cm", "product_code": "MAP-SC13", "brand": "Maped", "type": "Scissors", "unit": "box", "contains": 12, "inner_unit": "pcs", "quantity": 4},
    {"name": "Joy Ruler 12in", "product_code": "JOY-R12", "brand": "Joy", "type": "Ruler", "unit": "box", "contains": 24, "inner_unit": "pcs", "quantity": 5},
    {"name": "Casio FX-991ES Plus", "product_code": "CAS-FX991", "brand": "Casio", "type": "Scientific Calculator", "unit": "pcs", "quantity": 5}
  ]$j$, 'National Book Store Wholesale', null, v_user);

  perform receive_many($j$[
    {"name": "Veco Notebook 80 Leaves", "product_code": "VEC-NB80", "brand": "Veco", "type": "Notebook", "unit": "pack", "contains": 10, "inner_unit": "pcs", "quantity": 20},
    {"name": "Hard Copy Bond Paper A4 70gsm", "product_code": "HC-A4-70", "brand": "Hard Copy", "type": "Bond Paper", "unit": "box", "contains": 10, "inner_unit": "ream", "quantity": 8},
    {"name": "Best Buy Pad Paper Grade 3", "product_code": "BB-PAD-G3", "brand": "Best Buy", "type": "Pad Paper", "unit": "pack", "contains": 10, "inner_unit": "pcs", "quantity": 15},
    {"name": "Crayola Crayons 16 Colors", "product_code": "CRY-16", "brand": "Crayola", "type": "Crayons", "unit": "box", "contains": 12, "inner_unit": "set", "quantity": 6},
    {"name": "Elmer's School Glue 40g", "product_code": "ELM-G40", "brand": "Elmer's", "type": "School Glue", "unit": "box", "contains": 24, "inner_unit": "bottle", "quantity": 5}
  ]$j$, 'Paper & Arts Trading', null, v_user);

  -- Second delivery of two items already on file: the product code finds them.
  perform receive_many($j$[
    {"product_code": "MON-P2", "unit": "box", "quantity": 10},
    {"product_code": "PAN-BP-BK", "unit": "box", "quantity": 5}
  ]$j$, 'National Book Store Wholesale', 'Restock', v_user);

  -- ---- Prices (an admin in Edit item); a change reaches the whole brand + type group ----
  for c in select * from (values
    ('PIL-GT04-BK', 'box', 780), ('PIL-GT04-BK', 'pcs', 70),
    ('PAN-BP-BK', 'box', 400), ('PAN-BP-BK', 'pcs', 9),
    ('MON-P2', 'box', 120), ('MON-P2', 'pcs', 11),
    ('FC-ERS-DF', 'box', 300), ('FC-ERS-DF', 'pcs', 16),
    ('STB-HL-YL', 'box', 550), ('STB-HL-YL', 'pcs', 58),
    ('KOK-CT', 'box', 650), ('KOK-CT', 'pcs', 70),
    ('MAP-SC13', 'box', 600), ('MAP-SC13', 'pcs', 55),
    ('JOY-R12', 'box', 288), ('JOY-R12', 'pcs', 13),
    ('CAS-FX991', 'pcs', 1250),
    ('VEC-NB80', 'pack', 350), ('VEC-NB80', 'pcs', 38),
    ('HC-A4-70', 'box', 2400), ('HC-A4-70', 'ream', 250),
    ('BB-PAD-G3', 'pack', 250), ('BB-PAD-G3', 'pcs', 27),
    ('CRY-16', 'box', 1080), ('CRY-16', 'set', 95),
    ('ELM-G40', 'box', 960), ('ELM-G40', 'bottle', 42)
  ) p(code, unit, price) loop
    update item_units set price = c.price
    where lower(name) = c.unit and item_id = (select id from items where product_code = c.code);
  end loop;

  -- Reorder level 2: a product with 2 or fewer of its bulk unit left at the department is LOW.
  update items set low_stock_level = 2;

  -- ---- Catalog ----
  for c in select * from (values
    ('Writing', array['Gel Pen', 'Ballpoint Pen', 'Pencil', 'Highlighter', 'Dust-Free Eraser', 'Correction Tape']),
    ('Paper', array['Notebook', 'Bond Paper', 'Pad Paper']),
    ('Art Supplies', array['Crayons', 'School Glue']),
    ('Tools', array['Scissors', 'Ruler', 'Scientific Calculator'])
  ) x(name, types) loop
    insert into catalog_categories (department_id, name, created_by) values (v_dept, c.name, v_user) returning id into v_cat;
    perform catalog_save_item(v_dept, null, v_cat, t) from unnest(c.types) t;
  end loop;

  -- ---- Release to School Supplies (Kokuyo and Casio stay at central) ----
  perform release_many(v_dept, jsonb_build_array(
    jsonb_build_object('unit_ids', pg_temp.u('Pilot', 'Gel Pen', 'box'), 'quantity', 8),
    jsonb_build_object('unit_ids', pg_temp.u('Panda', 'Ballpoint Pen', 'box'), 'quantity', 9),
    jsonb_build_object('unit_ids', pg_temp.u('Mongol', 'Pencil', 'box'), 'quantity', 12),
    jsonb_build_object('unit_ids', pg_temp.u('Faber-Castell', 'Dust-Free Eraser', 'box'), 'quantity', 4),
    jsonb_build_object('unit_ids', pg_temp.u('Stabilo', 'Highlighter', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('Maped', 'Scissors', 'box'), 'quantity', 2),
    jsonb_build_object('unit_ids', pg_temp.u('Joy', 'Ruler', 'box'), 'quantity', 2),
    jsonb_build_object('unit_ids', pg_temp.u('Veco', 'Notebook', 'pack'), 'quantity', 8),
    jsonb_build_object('unit_ids', pg_temp.u('Hard Copy', 'Bond Paper', 'box'), 'quantity', 4),
    jsonb_build_object('unit_ids', pg_temp.u('Best Buy', 'Pad Paper', 'pack'), 'quantity', 6),
    jsonb_build_object('unit_ids', pg_temp.u('Crayola', 'Crayons', 'box'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('Elmer''s', 'School Glue', 'box'), 'quantity', 2)
  ), 'Opening stock', v_user);

  -- ---- Sales and uses: two counters a day for 14 days (d = days ago), packs opened as pieces run out ----
  for d in reverse 13..0 loop
    -- Morning counter
    v_at := case when d = 0 then now() - interval '3 hours'
      else (((now() at time zone 'Asia/Manila')::date - d) + make_time(9 + d % 3, 15, 0)) at time zone 'Asia/Manila' end;
    perform record_sales_many(v_dept, jsonb_build_array(
      jsonb_build_object('unit_ids', pg_temp.u('Panda', 'Ballpoint Pen', 'pcs'), 'quantity', 6 + d % 4),
      jsonb_build_object('unit_ids', pg_temp.u('Mongol', 'Pencil', 'pcs'), 'quantity', 5 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('Faber-Castell', 'Dust-Free Eraser', 'pcs'), 'quantity', 3 + d % 2),
      jsonb_build_object('unit_ids', pg_temp.u('Veco', 'Notebook', 'pcs'), 'quantity', 4 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('Best Buy', 'Pad Paper', 'pcs'), 'quantity', 3 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('Joy', 'Ruler', 'pcs'), 'quantity', 2)
    ), 'sale', null, v_staff, v_at);

    -- Afternoon counter
    v_at := case when d = 0 then now() - interval '30 minutes'
      else (((now() at time zone 'Asia/Manila')::date - d) + make_time(14 + d % 4, 40, 0)) at time zone 'Asia/Manila' end;
    perform record_sales_many(v_dept, jsonb_build_array(
      jsonb_build_object('unit_ids', pg_temp.u('Pilot', 'Gel Pen', 'pcs'), 'quantity', 2 + d % 3),
      jsonb_build_object('unit_ids', pg_temp.u('Hard Copy', 'Bond Paper', 'ream'), 'quantity', 1 + d % 2),
      jsonb_build_object('unit_ids', pg_temp.u('Crayola', 'Crayons', 'set'), 'quantity', 1),
      jsonb_build_object('unit_ids', pg_temp.u('Elmer''s', 'School Glue', 'bottle'), 'quantity', 1 + d % 2),
      jsonb_build_object('unit_ids', pg_temp.u('Stabilo', 'Highlighter', 'pcs'), 'quantity', 1 + d % 2)
    ) || case when d % 2 = 0
      then jsonb_build_array(jsonb_build_object('unit_ids', pg_temp.u('Maped', 'Scissors', 'pcs'), 'quantity', 1))
      else '[]'::jsonb end, 'sale', null, v_staff, v_at);

    -- The shop's own printing: a ream every third day.
    if d % 3 = 0 then
      perform record_sales_many(v_dept, jsonb_build_array(
        jsonb_build_object('unit_ids', pg_temp.u('Hard Copy', 'Bond Paper', 'ream'), 'quantity', 1)
      ), 'use', 'Price lists and signs', v_staff, v_at - interval '2 hours');
    end if;
  end loop;

  -- A third sale today, and a customer bringing back a pen.
  perform record_sales_many(v_dept, jsonb_build_array(
    jsonb_build_object('unit_ids', pg_temp.u('Panda', 'Ballpoint Pen', 'pcs'), 'quantity', 3),
    jsonb_build_object('unit_ids', pg_temp.u('Mongol', 'Pencil', 'pcs'), 'quantity', 2)
  ), 'sale', null, v_staff, now() - interval '90 minutes');
  perform record_sales_many(v_dept, jsonb_build_array(
    jsonb_build_object('unit_ids', pg_temp.u('Panda', 'Ballpoint Pen', 'pcs'), 'quantity', 1)
  ), 'return', 'Ink not flowing', v_staff, now() - interval '20 minutes');

  -- ---- An open stock request from the department ----
  insert into stock_requests (department_id, note, created_by)
    values (v_dept, 'Running out before school opening', v_staff) returning id into v_req;
  insert into stock_request_lines (request_id, brand, type, unit, quantity) values
    (v_req, 'Maped', 'Scissors', 'box', 3),
    (v_req, 'Elmer''s', 'School Glue', 'box', 4),
    (v_req, 'Kokuyo', 'Correction Tape', 'box', 2);
end $$;

-- Check: what was made.
select
  (select count(*) from items) as items,
  (select count(*) from item_units where price is null) as unpriced_units,
  (select count(*) from stock_entries) as stock_entries,
  (select count(*) from stock_entries where kind = 'sale') as sales,
  (select count(*) from stock_entries where kind = 'open') as packs_opened,
  (select count(*) from catalog_items) as catalog_items,
  (select count(*) from stock_requests) as stock_requests;

commit;
