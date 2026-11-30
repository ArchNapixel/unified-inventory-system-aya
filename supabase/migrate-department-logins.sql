-- One-time update for department logins (phase 2). Run once in the Supabase SQL editor; schema.sql already has it.
-- Existing accounts are unchanged (admins and encoders have no department).

begin;

alter table profiles
  drop constraint profiles_role_check,
  add constraint profiles_role_check check (role in ('admin', 'encoder', 'department')),
  add column department_id uuid references departments(id) on delete restrict,
  add constraint profiles_department_check check ((role = 'department') = (department_id is not null));

commit;
