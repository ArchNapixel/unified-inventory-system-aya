-- Product catalog per department: categories ("Erasers") holding the types the business sells ("Dust-Free Eraser").
-- Run once in the Supabase SQL editor. Changes no existing data.
-- A catalog item is a central type (types.id), so the department's stock of that type (any brand) shows on it.
-- merge_type moves catalog items to the target; delete_type refuses a type a catalog uses.

begin;

create table catalog_categories (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null references departments(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  unique (id, department_id)  -- for catalog_items' composite key
);
create unique index catalog_categories_name_key on catalog_categories (department_id, lower(name));
alter table catalog_categories enable row level security;
create trigger catalog_categories_audit after insert or update or delete on catalog_categories
  for each row execute function log_change();

-- Names tidied like items: single spaces, Title Case.
create function normalize_catalog_category() returns trigger language plpgsql as $$
begin
  new.name := title_case(regexp_replace(trim(new.name), '\s+', ' ', 'g'));
  return new;
end $$;
create trigger catalog_categories_normalize before insert or update of name on catalog_categories
  for each row execute function normalize_catalog_category();

-- One row per type a department sells, filed under one of its own categories (the composite key keeps both in the
-- same department). Deleting a category deletes its catalog items; stock is never touched.
create table catalog_items (
  id uuid primary key default gen_random_uuid(),
  department_id uuid not null,
  category_id uuid not null,
  type_id uuid not null references types(id),
  created_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  foreign key (category_id, department_id) references catalog_categories (id, department_id) on delete cascade,
  unique (department_id, type_id)
);
alter table catalog_items enable row level security;
create trigger catalog_items_audit after insert or update or delete on catalog_items
  for each row execute function log_change();

-- Adds (p_id null) or changes a catalog item: files type p_type under category p_category. An unknown type name is
-- added to the central type list, as Add item does; an inactive one is refused.
create function catalog_save_item(p_department uuid, p_id uuid, p_category uuid, p_type text) returns uuid
language plpgsql as $$
declare
  v_name text := title_case(regexp_replace(trim(coalesce(p_type, '')), '\s+', ' ', 'g'));
  t types;
  v_id uuid;
  v_cat text;
begin
  if v_name = '' then raise exception 'Enter a type.'; end if;
  if not exists (select 1 from catalog_categories where id = p_category and department_id = p_department) then
    raise exception 'That category no longer exists. Refresh the page and try again.';
  end if;
  select * into t from types where match_key = list_key(v_name);
  if not found then
    insert into types (name, match_key, created_by) values (v_name, list_key(v_name), acting_user()) returning * into t;
  elsif not t.active then
    raise exception 'Type “%” is inactive. Ask an admin to reactivate it.', t.name;
  end if;
  select c.name into v_cat from catalog_items i join catalog_categories c on c.id = i.category_id
    where i.department_id = p_department and i.type_id = t.id and i.id is distinct from p_id;
  if found then raise exception '“%” is already in the catalog, under %.', t.name, v_cat; end if;
  if p_id is null then
    insert into catalog_items (department_id, category_id, type_id, created_by)
      values (p_department, p_category, t.id, acting_user()) returning id into v_id;
  else
    update catalog_items set category_id = p_category, type_id = t.id
      where id = p_id and department_id = p_department returning id into v_id;
    if v_id is null then raise exception 'That catalog item no longer exists. Refresh the page and try again.'; end if;
  end if;
  return v_id;
end $$;

-- merge_type: catalog items follow the type into the target (dropped where that department already lists the target).
create or replace function merge_type(p_source uuid, p_target uuid) returns void language plpgsql as $$
declare
  s types;
  t types;
begin
  if p_source = p_target then raise exception 'Pick a different type to merge into.'; end if;
  select * into s from types where id = p_source for update;
  select * into t from types where id = p_target for update;
  if s.id is null or t.id is null then raise exception 'That type no longer exists. Refresh the page and try again.'; end if;
  if not t.active then raise exception 'Reactivate “%” first, or merge into an active type.', t.name; end if;
  perform set_config('app.managing_lists', 'on', true);
  update items set type = t.name where list_key(type) = s.match_key;
  delete from catalog_items c where c.type_id = s.id
    and exists (select 1 from catalog_items x where x.department_id = c.department_id and x.type_id = t.id);
  update catalog_items set type_id = t.id where type_id = s.id;
  insert into audit_log (user_id, action, table_name, record_id, before, after)
    values (acting_user(), 'update', 'types', t.id, to_jsonb(s), to_jsonb(t) || jsonb_build_object('merged_from', s.name));
  delete from types where id = s.id;
  perform set_config('app.managing_lists', '', true);
end $$;

-- delete_type: also refused while a department's catalog lists it.
create or replace function delete_type(p_id uuid) returns void language plpgsql as $$
declare
  v types;
begin
  select * into v from types where id = p_id for update;
  if not found then raise exception 'That type no longer exists. Refresh the page and try again.'; end if;
  if exists (select 1 from items where list_key(type) = v.match_key) then
    raise exception '“%” is used by items, so it can’t be deleted. Merge it into another type or deactivate it.', v.name;
  end if;
  if exists (select 1 from catalog_items where type_id = p_id) then
    raise exception '“%” is in a department’s catalog, so it can’t be deleted. Remove it from the catalog first, or merge it.', v.name;
  end if;
  delete from types where id = p_id;
end $$;

commit;
