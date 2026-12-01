-- One-time update for staying signed in. Run once in the Supabase SQL editor; schema.sql already has it.
-- Adds things only: existing data is unchanged.

begin;

-- Hours a sign-in lasts (renewed quietly) before the password is asked again.
alter table settings add column session_hours integer not null default 12 check (session_hours between 1 and 168);

-- Signs a user out everywhere (after a password change): their refresh tokens go with their sessions, and access
-- tokens for a deleted session are refused. Only the server (service role) may call it.
create function end_sessions(p_user uuid) returns void language sql security definer set search_path = '' as $$
  delete from auth.sessions where user_id = p_user;
$$;
revoke execute on function end_sessions(uuid) from public, anon, authenticated;
grant execute on function end_sessions(uuid) to service_role;

commit;
