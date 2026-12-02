-- Self-check for the stock ledger. Changes nothing: it runs inside a transaction that is rolled back.
-- Run it in the Supabase SQL editor after the schema or conversion. It ends with the notice
-- "ledger check passed", or stops at the first failure with an error saying which one.

begin;

do $$
declare
  dept uuid;
  pen uuid;
  box uuid;
  received uuid;
  released uuid;
  reversal uuid;
  central numeric;
  at_dept numeric;
begin
  insert into departments (name) values ('__ledger check') returning id into dept;

  -- Receiving creates the item and its unit, and adds the stock at the central inventory.
  received := receive_stock(null, '__ledger check pen', null, '__Check', 'Ledger Pen', 'box', false, null, null, null, 20, 'Supplier', null, null);
  select item_id, unit_id into pen, box from stock_lines where entry_id = received;
  assert (select quantity from stock_balances where unit_id = box and department_id is null) = 20, 'receiving 20 box gives 20 at central';

  -- An unpriced unit can't be released.
  begin
    perform release_stock(box, 1, dept, null, null);
    raise exception 'releasing an unpriced unit should fail';
  exception when raise_exception then
    if sqlerrm not like '%isn''t ready to release: set the price of box.' then raise; end if;
  end;

  update item_units set price = 450 where id = box;
  released := release_stock(box, 5, dept, null, null);
  select quantity into central from stock_balances where unit_id = box and department_id is null;
  select quantity into at_dept from stock_balances where unit_id = box and department_id = dept;
  assert central = 15 and at_dept = 5, 'releasing 5 box moves them from central to the department';

  -- Releasing more than is in stock fails.
  begin
    perform release_stock(box, 16, dept, null, null);
    raise exception 'releasing more than in stock should fail';
  exception when raise_exception then
    if sqlerrm not like 'Not enough stock%' then raise; end if;
  end;

  -- A whole-number unit refuses decimals.
  begin
    perform release_stock(box, 1.5, dept, null, null);
    raise exception 'releasing 1.5 box should fail';
  exception when raise_exception then
    if sqlerrm not like '%can''t be split%' then raise; end if;
  end;

  -- A reversal needs a reason.
  begin
    perform reverse_entry(released, '  ', null);
    raise exception 'reversing without a reason should fail';
  exception when raise_exception then
    if sqlerrm not like 'Enter the reason%' then raise; end if;
  end;

  -- Reversing the release puts the stock back.
  reversal := reverse_entry(released, 'wrong department', null);
  select quantity into central from stock_balances where unit_id = box and department_id is null;
  select quantity into at_dept from stock_balances where unit_id = box and department_id = dept;
  assert central = 20 and at_dept = 0, 'reversing the release returns the 5 box to central';

  -- An entry can be reversed only once, and a reversal can't be reversed.
  begin
    perform reverse_entry(released, 'again', null);
    raise exception 'reversing twice should fail';
  exception when raise_exception then
    if sqlerrm not like '%already been reversed%' then raise; end if;
  end;
  begin
    perform reverse_entry(reversal, 'undo the undo', null);
    raise exception 'reversing a reversal should fail';
  exception when raise_exception then
    if sqlerrm not like 'A reversal can''t be reversed%' then raise; end if;
  end;

  -- A delivery whose stock was released can't be reversed.
  perform release_stock(box, 15, dept, null, null);
  begin
    perform reverse_entry(received, 'wrong count', null);
    raise exception 'reversing a delivery that was released should fail';
  exception when raise_exception then
    if sqlerrm not like 'Not enough stock%' then raise; end if;
  end;

  -- Ledger rows can't be edited.
  begin
    update stock_entries set note = 'edited' where id = received;
    raise exception 'editing an entry should fail';
  exception when raise_exception then
    if sqlerrm not like '%append-only%' then raise; end if;
  end;

  -- A decimal unit accepts 2.5, and a new unit name is added to the same item.
  perform receive_stock(pen, null, null, null, null, 'kg', true, null, null, null, 2.5, null, null, null);
  assert (select b.quantity from stock_balances b join item_units u on u.id = b.unit_id
          where u.item_id = pen and u.name = 'kg' and b.department_id is null) = 2.5, 'receiving 2.5 kg adds a kg unit with 2.5';

  -- The item now has an unpriced kg not linked to box: none of it can leave central until both are set.
  begin
    perform release_stock(box, 1, dept, null, null);
    raise exception 'releasing an item that isn''t ready should fail';
  exception when raise_exception then
    if sqlerrm not like '%isn''t ready to release: set the price of kg, what 1 box holds.' then raise; end if;
  end;

  -- Opening packs at the department (it holds 15 box from the release above).
  declare
    pc uuid;
    short uuid;
    box_at numeric;
    pc_at numeric;
  begin
    -- A box can't be opened until the admin has said what it holds.
    begin
      perform open_pack(dept, box, 1, null, null, null);
      raise exception 'opening without contents should fail';
    exception when raise_exception then
      if sqlerrm not like 'Ask the owner to set what 1 box holds%' then raise; end if;
    end;

    -- The admin adds the pc unit and sets 1 box = 50 pc, but no pc price yet: still refused.
    insert into item_units (item_id, name) values (pen, 'pc') returning id into pc;
    update item_units set contains = 50, contains_unit_id = pc where id = box;
    begin
      perform open_pack(dept, box, 1, null, null, null);
      raise exception 'opening into an unpriced pc should fail';
    exception when raise_exception then
      if sqlerrm not like 'Ask the owner to set the price of a pc%' then raise; end if;
    end;

    -- With the pc priced, opening 1 box and then 2 more gives 3 × 50 pc.
    update item_units set price = 10 where id = pc;
    perform open_pack(dept, box, 1, null, null, null);
    perform open_pack(dept, box, 2, null, null, null);
    select quantity into box_at from stock_balances where unit_id = box and department_id = dept;
    select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
    assert box_at = 12 and pc_at = 150, 'opening 3 box in total leaves 12 box and 150 pc';

    -- A short box needs a note, and records the count actually found.
    begin
      perform open_pack(dept, box, 1, 48, '  ', null);
      raise exception 'a short box without a note should fail';
    exception when raise_exception then
      if sqlerrm not like 'Add a note%' then raise; end if;
    end;
    short := open_pack(dept, box, 1, 48, 'two pens missing', null);
    select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
    assert pc_at = 198, 'a short box adds the 48 found, not 50';

    -- Not enough boxes at the department.
    begin
      perform open_pack(dept, box, 12, null, null, null);
      raise exception 'opening more boxes than the department has should fail';
    exception when raise_exception then
      if sqlerrm not like 'Not enough stock%' then raise; end if;
    end;

    -- Reversing an opening puts the box back and takes the pieces away.
    perform reverse_entry(short, 'opened the wrong box', null);
    select quantity into box_at from stock_balances where unit_id = box and department_id = dept;
    select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
    assert box_at = 12 and pc_at = 150, 'reversing the short-box opening returns 1 box and removes 48 pc';

    -- Sales record the unit's central price.
    declare
      sold uuid;
      other uuid;
    begin
      -- Ids go in variables first: a function in a where clause runs once per row checked.
      sold := record_sale(dept, box, 2, 'sale', null, null);
      assert (select price from stock_lines where entry_id = sold) = 450, 'a box sale records the box price, 450';
      other := record_sale(dept, pc, 30, 'sale', null, null);
      assert (select price from stock_lines where entry_id = other) = 10, 'a pc sale records the pc price, 10';
      other := record_sale(dept, pc, 5, 'use', 'cleaning', null);
      assert (select price from stock_lines where entry_id = other) is null, 'using stock records no price';
      select quantity into box_at from stock_balances where unit_id = box and department_id = dept;
      select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
      assert box_at = 10 and pc_at = 115, 'selling 2 box and 30 pc and using 5 pc leaves 10 box and 115 pc';

      -- Reversing a sale puts the stock back.
      perform reverse_entry(sold, 'rang up the wrong item', null);
      assert (select quantity from stock_balances where unit_id = box and department_id = dept) = 12, 'reversing the sale returns 2 box';

      -- More than the department has.
      begin
        perform record_sale(dept, pc, 116, 'use', null, null);
        raise exception 'using more than the department has should fail';
      exception when raise_exception then
        if sqlerrm not like 'Not enough stock%' then raise; end if;
      end;

      -- An unpriced unit can't be sold, but can still be used.
      update item_units set price = null where id = box;
      begin
        perform record_sale(dept, box, 1, 'sale', null, null);
        raise exception 'selling an unpriced unit should fail';
      exception when raise_exception then
        if sqlerrm not like '%has no price yet%' then raise; end if;
      end;
      perform record_sale(dept, box, 1, 'use', null, null);
    end;
  end;

  -- A delivery can say what 1 of its unit holds: the smaller unit is added unpriced, and a loop is refused.
  declare
    cup uuid;
  begin
    received := receive_stock(null, '__ledger check cup', null, '__Check', 'Ledger Cup', 'case', false, 12, 'pc', false, 1, null, null, null);
    select item_id into cup from stock_lines where entry_id = received;
    assert (select contains from item_units where item_id = cup and name = 'case') = 12
      and exists (select 1 from item_units where item_id = cup and name = 'pc' and price is null), 'receiving with contents adds pc and sets 1 case = 12 pc';
    begin
      perform receive_stock(cup, null, null, null, null, 'pc', false, 2, 'case', false, 1, null, null, null);
      raise exception 'a pc holding a case should fail';
    exception when raise_exception then
      if sqlerrm not like 'A pc can''t hold a case%' then raise; end if;
    end;
  end;

  -- Items with the same brand + type share each unit's price and pack contents.
  declare
    twin uuid;
    twin_box uuid;
  begin
    update item_units set price = 450 where id = box;
    received := receive_stock(null, '__ledger check pen 2', null, '__check', 'ledger pen', 'box', false, null, null, null, 3, null, null, null);
    select item_id, unit_id into twin, twin_box from stock_lines where entry_id = received;
    assert (select price from item_units where id = twin_box) = 450, 'a new item in the group takes the box price';
    assert (select contains from item_units where id = twin_box) = 50
      and (select price from item_units where item_id = twin and name = 'pc') = 10, 'and the box contents, adding its pc unit at the pc price';
    update item_units set price = 470 where id = twin_box;
    assert (select price from item_units where id = box) = 470, 'a price change reaches the whole group';
    assert item_setup_missing(twin) is null, 'a new item joining a ready group is ready';

    -- A merged department row sells oldest item first: the department has 11 pen box; 2 twin box arrive.
    perform release_stock(twin_box, 2, dept, null, null);
    perform record_sale_fifo(dept, array[box, twin_box], 12, 'use', null, null);
    assert (select quantity from stock_balances where unit_id = box and department_id = dept) = 0
      and (select quantity from stock_balances where unit_id = twin_box and department_id = dept) = 1, 'using 12 box takes the 11 older ones, then 1 newer';
    begin
      perform record_sale_fifo(dept, array[box, twin_box], 2, 'use', null, null);
      raise exception 'using more than the merged row has should fail';
    exception when raise_exception then
      if sqlerrm not like 'Not enough stock: only 1 here.' then raise; end if;
    end;
  end;

  -- Expiry dates: stock moves in batches, earliest expiry first; the mark is shared by the brand + type group.
  declare
    tin uuid;
    tin_box uuid;
    tin_pc uuid;
    tin2 uuid;
    r uuid;
  begin
    received := receive_stock(null, '__ledger check tin', null, '__Check', 'Ledger Tin', 'box', false, 10, 'pc', false, 5, null, null, null, true, current_date + 60);
    select item_id, unit_id into tin, tin_box from stock_lines where entry_id = received;
    select id into tin_pc from item_units where item_id = tin and name = 'pc';
    assert (select has_expiry from items where id = tin), 'the delivery marked the item as having an expiry date';
    begin
      perform receive_stock(tin, null, null, null, null, 'box', false, null, null, null, 1, null, null, null);
      raise exception 'a marked item without an expiry date should fail';
    exception when raise_exception then
      if sqlerrm not like 'Enter the expiry date.' then raise; end if;
    end;
    perform receive_stock(tin, null, null, null, null, 'box', false, null, null, null, 4, null, null, null, null, current_date + 10);
    assert (select count(*) from stock_balances where unit_id = tin_box and department_id is null) = 2, 'two deliveries with different dates are two batches';
    update item_units set price = 5 where item_id = tin;

    -- A release takes the nearest date first and spans batches: 6 box = 4 (in 10 days) + 2 (in 60 days).
    r := release_stock(tin_box, 6, dept, null, null);
    assert (select quantity from stock_balances where unit_id = tin_box and department_id = dept and expires_on = current_date + 10) = 4
      and (select quantity from stock_balances where unit_id = tin_box and department_id = dept and expires_on = current_date + 60) = 2
      and (select quantity from stock_balances where unit_id = tin_box and department_id is null) = 3, 'a release takes the earliest batch first, then the next';

    -- Opening a box takes the earliest batch's box, and its pieces keep that date.
    perform open_pack(dept, tin_box, 5, null, null, null);
    assert (select quantity from stock_balances where unit_id = tin_pc and department_id = dept and expires_on = current_date + 10) = 40
      and (select quantity from stock_balances where unit_id = tin_pc and department_id = dept and expires_on = current_date + 60) = 10, 'pieces keep the expiry date of the box they came from';

    -- Reversing the release puts each batch back under its own date.
    reversal := reverse_entry(r, 'check', null);
    assert (select quantity from stock_balances where unit_id = tin_box and department_id is null and expires_on = current_date + 10) = 4, 'a reversal returns each batch under its date';

    -- A second item of the same brand + type takes the group's mark.
    received := receive_stock(null, '__ledger check tin 2', null, '__check', 'ledger tin', 'box', false, null, null, null, 1, null, null, null, null, current_date + 5);
    select item_id into tin2 from stock_lines where entry_id = received;
    assert (select has_expiry from items where id = tin2), 'a new item joining a marked group is marked';
    update items set has_expiry = false where id = tin;
    assert not (select has_expiry from items where id = tin2), 'unmarking one item reaches the group';
  end;

  -- Deleting the item removes its whole history and its stock everywhere; other ledger rows stay locked.
  perform delete_item(pen);
  assert not exists (select 1 from stock_lines where item_id = pen) and not exists (select 1 from stock_balances where item_id = pen)
    and not exists (select 1 from items where id = pen), 'delete_item removes the item, its lines and its balances';
  if exists (select 1 from stock_entries) then  -- other (real) entries, if any, are still protected
    begin
      delete from stock_entries where id = (select id from stock_entries limit 1);
      raise exception 'deleting a ledger entry outside delete_item should fail';
    exception when raise_exception then
      if sqlerrm not like '%append-only%' then raise; end if;
    end;
  end if;

  -- Every sale line has a price and no other line does (this also checks the real data).
  assert not exists (select 1 from stock_lines l join stock_entries e on e.id = l.entry_id where (e.kind = 'sale') <> (l.price is not null)),
    'a sale line without a price, or a price on a line that isn''t a sale';

  raise notice 'ledger check passed';
end $$;

rollback;
