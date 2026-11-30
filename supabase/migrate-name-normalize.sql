-- One-time update: item names are saved in Title Case and product codes in uppercase, on every save from anywhere,
-- and existing items are tidied once. Run once in the Supabase SQL editor; schema.sql already has the trigger.
-- Each tidied item gets an "update" entry in the audit log (no user: changed outside the app).

begin;

-- Title Case that keeps the rest of each word as typed (PVC, iPhone, 750ml): the first letter after a space or
-- punctuation is capitalized. Same rule as titleCase in client/src/spelling.ts.
create function title_case(s text) returns text language plpgsql immutable as $$
declare
  result text := '';
  prev text := ' ';
  ch text;
begin
  for i in 1..coalesce(length(s), 0) loop
    ch := substr(s, i, 1);
    if prev !~ '[[:alnum:]''’]' then ch := upper(ch); end if;
    result := result || ch;
    prev := ch;
  end loop;
  return result;
end $$;

-- Every save, from any path: names tidied to single spaces and Title Case, product codes uppercase (blank = none).
create function normalize_item() returns trigger language plpgsql as $$
begin
  new.name := title_case(regexp_replace(trim(new.name), '\s+', ' ', 'g'));
  new.product_code := nullif(upper(trim(new.product_code)), '');
  return new;
end $$;

create trigger items_normalize before insert or update of name, product_code on items
  for each row execute function normalize_item();

-- Codes that differ only in case (pl3141 and PL3141) would clash once uppercase: stop and name them, so the admin
-- can change one in Edit item first. Nothing is saved when this stops.
do $$
declare clash text;
begin
  select string_agg(code, ', ') into clash from (
    select upper(trim(product_code)) as code from items where product_code is not null
    group by 1 having count(*) > 1
  ) c;
  if clash is not null then
    raise exception 'These product codes are used by more than one item once uppercase: %. Change one of each in Edit item, then run this again.', clash;
  end if;
end $$;

-- Tidy existing items; the trigger does the work, and unchanged rows add nothing to the audit log.
update items set name = name, product_code = product_code;

commit;
