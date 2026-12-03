-- Self-check for the Hardware module (Defects, lots, For pick-up, its sell list) and settings per department.
-- Changes nothing: it runs inside a transaction that is rolled back. Run it after migrate-hardware.sql. It ends with the
-- notice "hardware check passed", or stops at the first failure with an error saying which one.

begin;

do $$
declare
  hw uuid := (select id from departments where code = 'hardware');
  nail uuid; kg uuid;
  drill uuid; drill_unit uuid;
  s1 uuid; s2 uuid;
  ids uuid[];
  e uuid;
  d uuid;
  p uuid;
  moves uuid[];
  here numeric;
begin
  assert hw is not null, 'the Hardware department is seeded';
  assert (select pickup_wait_days from department_settings where department_id = hw) = 14, 'Hardware has its own settings';

  -- 50 kg of nails at Hardware; 10 go into lot A.
  e := receive_stock(null, '__hw nail', '__HW-1', '__Check', 'Common Nail 2 In', 'kg', true, null, null, null, 50, null, null, null);
  select item_id, unit_id into nail, kg from stock_lines where entry_id = e;
  update item_units set price = 80 where id = kg;
  perform release_stock(kg, 50, hw, null, null);
  e := hw_set_lot(hw, kg, null, 10, ' a ', null);
  assert (select quantity from stock_balances where department_id = hw and unit_id = kg and lot_no = 'A') = 10, 'set lot moves 10 into lot A';

  -- Selling 4 from lot A takes only from lot A; 2.5 without a lot takes the no-lot stock first.
  ids := hw_sell(hw, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 4, 'lot', 'a')), null, null, null, null);
  assert (select quantity from stock_balances where department_id = hw and unit_id = kg and lot_no = 'A') = 6, 'a lot sale takes from that lot';
  assert (select price from stock_lines where entry_id = ids[1]) = 80, 'a lot sale records the price';
  begin
    perform hw_sell(hw, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 7, 'lot', 'A')), null, null, null, null);
    raise exception 'selling more than the lot holds should fail';
  exception when raise_exception then
    if sqlerrm not like '%Not enough stock in lot A: only 6 here.' then raise; end if;
  end;

  -- no_lot sells only stock without a lot.
  ids := hw_sell(hw, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 1, 'no_lot', true)), null, null, null, null);
  assert (select lot_no from stock_lines where entry_id = ids[1]) is null, 'a no-lot sale takes stock without a lot';
  assert (select quantity from stock_balances where department_id = hw and unit_id = kg and lot_no = 'A') = 6, 'and leaves lot A alone';
  -- Mark defective with lot '' takes only stock without a lot too.
  e := hw_mark_defective(hw, array[kg], 1, null, '', 'Rusty', 'stock', null);
  assert (select lot_no from stock_lines where entry_id = e) is null, 'a no-lot defect takes stock without a lot';
  assert (select quantity from stock_balances where department_id = hw and unit_id = kg and lot_no = 'A') = 6, 'and leaves lot A alone';

  -- Mark 3 kg defective, then repair: off the shelf and back.
  here := (select sum(quantity) from stock_balances where department_id = hw and unit_id = kg);
  e := hw_mark_defective(hw, array[kg], 3, null, null, 'Rusty', 'stock', null);
  select id into d from hw_defects where entry_id = e;
  assert (select sum(quantity) from stock_balances where department_id = hw and unit_id = kg) = here - 3, 'marking defective takes it off the shelf';
  assert (select status from hw_defects where id = d) = 'waiting', 'a new defect waits';
  e := hw_close_defect(d, 'repaired', null, null);
  assert (select sum(quantity) from stock_balances where department_id = hw and unit_id = kg) = here, 'a repair puts it back';
  -- Reopening reverses the repair; undoing the defect entry then marks it undone and puts the stock back.
  perform hw_reopen_defect(d, null);
  assert (select status from hw_defects where id = d) = 'waiting', 'reopen sets it waiting again';
  assert (select sum(quantity) from stock_balances where department_id = hw and unit_id = kg) = here - 3, 'reopening takes the repaired stock off again';
  perform hw_close_defect(d, 'written_off', 'Scrapped', null);
  begin
    perform reverse_entry((select entry_id from hw_defects where id = d), 'test', null);
    raise exception 'undoing a closed defect should fail';
  exception when raise_exception then
    if sqlerrm not like '%already closed%' then raise; end if;
  end;
  perform hw_reopen_defect(d, null);
  perform reverse_entry((select entry_id from hw_defects where id = d), 'test', null);
  assert (select status from hw_defects where id = d) = 'undone', 'undoing the defect entry marks it undone';
  assert (select sum(quantity) from stock_balances where department_id = hw and unit_id = kg) = here, 'and the stock is back';

  -- A defective return: refunded at the price and straight into Defects, the shelf unchanged.
  ids := hw_sell(hw, 'return', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 1, 'defective', true, 'reason', 'Bent')), null, null, null, null);
  assert cardinality(ids) = 2, 'a defective return is a return and a defect';
  assert (select sum(quantity) from stock_balances where department_id = hw and unit_id = kg) = here, 'a defective return never reaches the shelf';
  assert (select source from hw_defects where entry_id = ids[2]) = 'return', 'its defect says it came from a return';

  -- Pay now, pick up later: 5 kg for Juan, picked up 2 then the rest; undo a trip; a sale with pick-ups can't be undone.
  ids := hw_sell(hw, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 5)), null, 'Juan', null, null);
  select id into p from hw_pickups where customer = 'Juan';
  assert (select quantity from hw_pickup_lines where pickup_id = p) = 5, 'the pick-up line owes what was sold';
  moves := hw_pick_up(hw, (select id from hw_pickup_lines where pickup_id = p), null, 2, null);
  begin
    perform reverse_entry(ids[cardinality(ids)], 'test', null);
    raise exception 'undoing a sale already partly picked up should fail';
  exception when raise_exception then
    if sqlerrm not like '%already picked up%' then raise; end if;
  end;
  perform hw_undo_pick_up(hw, moves);
  assert (select picked from hw_pickup_lines where pickup_id = p) = 0, 'undoing a trip owes it again';
  perform hw_pick_up(hw, null, p, null, null);
  assert (select picked from hw_pickup_lines where pickup_id = p) = 5, 'pick up all takes what is left';
  begin
    perform hw_pick_up(hw, null, p, null, null);
    raise exception 'picking up again should fail';
  exception when raise_exception then
    if sqlerrm not like 'Nothing is left to pick up%' then raise; end if;
  end;
  begin
    perform hw_sell(hw, 'use', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 1)), null, 'Juan', null, null);
    raise exception 'a use picked up later should fail';
  exception when raise_exception then
    if sqlerrm <> 'Only a sale can be picked up later.' then raise; end if;
  end;
  -- Undoing a sale nobody picked up cancels its line.
  ids := hw_sell(hw, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', array[kg], 'quantity', 1)), null, 'Maria', '0917', null);
  perform reverse_entries(ids, 'test', null);
  assert (select cancelled from hw_pickup_lines l join hw_pickups k on k.id = l.pickup_id where k.customer = 'Maria'), 'undoing the sale cancels its pick-up line';

  -- Serial items: sold by serial, returned by typing it, marked defective and repaired.
  e := receive_stock(null, '__hw drill', '__HW-2', '__Check', 'Cordless Drill', 'unit', false, null, null, null, 2, null, null, null, null, null, null, true, array['sn-1', 'sn-2']);
  select item_id, unit_id into drill, drill_unit from stock_lines where entry_id = e;
  update item_units set price = 3500 where id = drill_unit;
  perform release_serials(hw, array(select id from unit_serials where item_id = drill), null, null);
  select id into s1 from unit_serials where serial = 'SN-1';
  select id into s2 from unit_serials where serial = 'SN-2';
  ids := hw_sell(hw, 'sale', jsonb_build_array(jsonb_build_object('unit_ids', array[drill_unit], 'serial_ids', array[s1])), null, null, null, null);
  assert (select state from unit_serials where id = s1) = 'sold', 'a serial sale marks it sold';
  ids := hw_sell(hw, 'return', jsonb_build_array(jsonb_build_object('unit_ids', array[drill_unit], 'serials', array[' sn-1 '], 'defective', true, 'reason', 'Dead on arrival')), null, null, null, null);
  assert (select state from unit_serials where id = s1) = 'defect', 'a defective serial return lands in Defects';
  assert (select quantity from stock_balances where department_id = hw and unit_id = drill_unit) = 1, 'only SN-2 is on the shelf';
  perform hw_close_defect((select id from hw_defects where entry_id = ids[2]), 'repaired', null, null);
  assert (select state from unit_serials where id = s1) = 'stock', 'a repaired serial is back in stock';
  assert (select quantity from stock_balances where department_id = hw and unit_id = drill_unit) = 2, 'both drills are on the shelf';
  begin
    perform hw_sell(hw, 'return', jsonb_build_array(jsonb_build_object('unit_ids', array[drill_unit], 'serials', array['SN-2'])), null, null, null, null);
    raise exception 'returning a serial never sold should fail';
  exception when raise_exception then
    if sqlerrm not like '%Serial number SN-2 wasn''t sold here.' then raise; end if;
  end;
  e := hw_mark_defective(hw, null, null, array[s2], null, 'Cracked case', 'stock', null);
  assert (select state from unit_serials where id = s2) = 'defect', 'marking a serial defective';

  raise notice 'hardware check passed';
end $$;

rollback;
