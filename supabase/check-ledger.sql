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
  received := receive_stock(null, '__ledger check pen', null, 'box', false, null, 20, 'Supplier', null, null);
  select item_id, unit_id into pen, box from stock_lines where entry_id = received;
  assert (select quantity from stock_balances where unit_id = box and department_id is null) = 20, 'receiving 20 box gives 20 at central';

  -- An unpriced unit can't be released.
  begin
    perform release_stock(box, 1, dept, null, null);
    raise exception 'releasing an unpriced unit should fail';
  exception when raise_exception then
    if sqlerrm not like '%has no price yet%' then raise; end if;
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
  perform receive_stock(pen, null, null, 'kg', true, null, 2.5, null, null, null);
  assert (select b.quantity from stock_balances b join item_units u on u.id = b.unit_id
          where u.item_id = pen and u.name = 'kg' and b.department_id is null) = 2.5, 'receiving 2.5 kg adds a kg unit with 2.5';

  -- Opening packs at the department (it holds 15 box from the release above).
  declare
    pc uuid;
    short uuid;
    box_at numeric;
    pc_at numeric;
  begin
    -- The first opening must say what a box holds.
    begin
      perform open_pack(dept, box, 1, null, null, null, null, null, null);
      raise exception 'opening without contents should fail';
    exception when raise_exception then
      if sqlerrm not like 'Enter what 1 box holds%' then raise; end if;
    end;

    -- First opening: saves "1 box = 50 pc" and adds the pc unit.
    perform open_pack(dept, box, 1, 'pc', 50, false, null, null, null);
    select id into pc from item_units where item_id = pen and name = 'pc';
    assert pc is not null, 'the first opening adds a pc unit';
    assert (select contains = 50 and contains_unit_id = pc from item_units where id = box), 'the first opening saves 1 box = 50 pc';

    -- Later openings use the saved contents, whatever else is passed.
    perform open_pack(dept, box, 2, 'ignored', 999, false, null, null, null);
    select quantity into box_at from stock_balances where unit_id = box and department_id = dept;
    select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
    assert box_at = 12 and pc_at = 150, 'opening 3 box in total leaves 12 box and 150 pc';

    -- A short box needs a note, and records the count actually found.
    begin
      perform open_pack(dept, box, 1, null, null, null, 48, '  ', null);
      raise exception 'a short box without a note should fail';
    exception when raise_exception then
      if sqlerrm not like 'Add a note%' then raise; end if;
    end;
    short := open_pack(dept, box, 1, null, null, null, 48, 'two pens missing', null);
    select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
    assert pc_at = 198, 'a short box adds the 48 found, not 50';

    -- Not enough boxes at the department.
    begin
      perform open_pack(dept, box, 12, null, null, null, null, null, null);
      raise exception 'opening more boxes than the department has should fail';
    exception when raise_exception then
      if sqlerrm not like 'Not enough stock%' then raise; end if;
    end;

    -- A pc can't hold a box, since a box already holds pcs.
    begin
      perform open_pack(dept, pc, 1, 'box', 2, false, null, null, null);
      raise exception 'a loop (pc holds box) should fail';
    exception when raise_exception then
      if sqlerrm not like 'box already holds pc%' then raise; end if;
    end;

    -- Reversing an opening puts the box back and takes the pieces away.
    perform reverse_entry(short, 'opened the wrong box', null);
    select quantity into box_at from stock_balances where unit_id = box and department_id = dept;
    select quantity into pc_at from stock_balances where unit_id = pc and department_id = dept;
    assert box_at = 12 and pc_at = 150, 'reversing the short-box opening returns 1 box and removes 48 pc';

    -- One department price per unit.
    insert into department_prices (department_id, unit_id, price) values (dept, pc, 12);
    begin
      insert into department_prices (department_id, unit_id, price) values (dept, pc, 13);
      raise exception 'a second price for the same unit and department should fail';
    exception when unique_violation then null;
    end;

    -- Sales record the price that applies at the department: its own price, else the normal one.
    declare
      sold uuid;
      other uuid;
    begin
      -- Ids go in variables first: a function in a where clause runs once per row checked.
      sold := record_sale(dept, box, 2, 'sale', null, null);
      assert (select price from stock_lines where entry_id = sold) = 450, 'a box sale records the normal price, 450';
      other := record_sale(dept, pc, 30, 'sale', null, null);
      assert (select price from stock_lines where entry_id = other) = 12, 'a pc sale records the department price, 12';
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

  -- Every sale line has a price and no other line does (this also checks the real data).
  assert not exists (select 1 from stock_lines l join stock_entries e on e.id = l.entry_id where (e.kind = 'sale') <> (l.price is not null)),
    'a sale line without a price, or a price on a line that isn''t a sale';

  raise notice 'ledger check passed';
end $$;

rollback;
