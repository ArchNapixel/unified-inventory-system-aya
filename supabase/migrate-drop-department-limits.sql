-- Departments are fixed modules (migrate-fixed-modules.sql), so their name and code length limits are no longer used.
-- Run once in the Supabase SQL editor.
alter table settings drop column max_department_name_length, drop column max_department_code_length;
