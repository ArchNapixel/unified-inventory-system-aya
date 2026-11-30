-- One-time update: admins can delete an item even when it has stock history; its whole history and its stock at
-- central and every department go with it. Run once in the Supabase SQL editor; schema.sql already has it.

begin;

-- Ledger rows can never be changed or removed, even with the service role key, except by delete_item (below), which
-- marks its own transaction to remove one item's whole history.
create or replace function ledger_is_append_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('app.deleting_item', true) = 'on' then return old; end if;
  raise exception '% is append-only: reverse an entry instead of changing it', tg_table_name;
end $$;

-- Admins delete an item for good, history and all: every ledger entry with a line for it (deliveries, releases,
-- openings, sales, use and their reversals), its stock at central and every department, its units, then the item.
-- One transaction. The audit log keeps the item's and units' deletion.
create function delete_item(p_item_id uuid) returns void language plpgsql as $$
declare
  v_entries uuid[];
begin
  if not exists (select 1 from items where id = p_item_id) then
    raise exception 'That item no longer exists. Refresh the page and try again.';
  end if;
  select coalesce(array_agg(distinct entry_id), '{}') into v_entries from stock_lines where item_id = p_item_id;
  perform set_config('app.deleting_item', 'on', true);
  delete from stock_lines where entry_id = any(v_entries);
  delete from stock_entries where id = any(v_entries) and reverses is not null;  -- reversals first: they point at originals
  delete from stock_entries where id = any(v_entries);
  delete from stock_balances where item_id = p_item_id;
  delete from items where id = p_item_id;  -- its units go with it (on delete cascade)
  perform set_config('app.deleting_item', '', true);
end $$;

commit;
