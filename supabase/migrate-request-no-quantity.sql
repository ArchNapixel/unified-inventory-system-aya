-- One-time update: stock requests name the products only, not how many. Old requests keep their quantities.
-- Run once in the Supabase SQL editor; schema.sql already has it.

alter table stock_request_lines alter column quantity drop not null;
