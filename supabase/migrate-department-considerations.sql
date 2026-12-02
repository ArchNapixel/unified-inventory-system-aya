-- One-time update for per-department considerations. Run once in the Supabase SQL editor; schema.sql already has it.
-- Adds departments.considerations: the opt-in features a department uses (only 'expiry' so far). Existing departments
-- start with none, so nothing changes for them.

begin;

alter table departments
  add column considerations text[] not null default '{}' check (considerations <@ array['expiry']);

commit;
