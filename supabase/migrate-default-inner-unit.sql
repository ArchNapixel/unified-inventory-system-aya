-- One-time update for the default smaller unit in Add items' pack contents ("1 box holds 20 pcs"). Run once in the
-- Supabase SQL editor; schema.sql already has it. Adds a setting and sets the default unit for new items to box.
alter table settings add column default_inner_unit text not null default 'pcs' check (default_inner_unit <> '');
update settings set default_unit = 'box' where default_unit = 'pcs';
