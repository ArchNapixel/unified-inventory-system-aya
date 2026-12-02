-- One-time update for the Master Dashboard card colours. Run once in the Supabase SQL editor; schema.sql already has it.
-- Adds three settings (the % of a department's products that are LOW that turns its card amber, orange and red).
-- Existing data is unchanged.

begin;

alter table settings
  add column health_watch_pct integer not null default 50 check (health_watch_pct between 1 and 100),
  add column health_warn_pct integer not null default 70 check (health_warn_pct between 1 and 100),
  add column health_critical_pct integer not null default 90 check (health_critical_pct between 1 and 100),
  add constraint settings_health_order_check check (health_watch_pct < health_warn_pct and health_warn_pct < health_critical_pct);

commit;
