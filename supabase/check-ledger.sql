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

  raise notice 'ledger check passed';
end $$;

rollback;
