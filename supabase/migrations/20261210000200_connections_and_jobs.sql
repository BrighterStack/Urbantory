-- A place in the app for the keys of outside services (mail, BUN OS), and a record of the
-- scheduled jobs. Both are for the whole group, not one site.

-- A group admin is an admin of every real (non-demo) location. Only they manage connections.
create function app.is_group_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null
     and exists (select 1 from public.location l where l.active and not l.is_demo)
     and not exists (
       select 1 from public.location l
        where l.active and not l.is_demo
          and not exists (select 1 from public.user_role r
                           where r.location_id = l.id and r.user_id = (select auth.uid()) and r.role = 'admin'));
$$;
revoke all on function app.is_group_admin() from public;
grant execute on function app.is_group_admin() to authenticated;

-- Keys and addresses of outside services. The value is stored encrypted (the app holds the
-- unlocking key in a Railway variable, not here), so a copy of the database alone reveals nothing.
-- Security rules are on and there is no rule letting anyone in: signed-in people can never read
-- or change this table directly. Only the server does, after checking the person is a group admin.
create table public.app_setting (
  name text primary key check (name ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  sealed bytea not null,
  hint text,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.app_setting enable row level security;
revoke all on public.app_setting from anon, authenticated;

-- Who set or cleared which connection, and when. Never the value.
create table public.app_setting_log (
  id bigint generated always as identity primary key,
  name text not null,
  action text not null check (action in ('set', 'cleared')),
  changed_by uuid,
  changed_at timestamptz not null default now()
);
alter table public.app_setting_log enable row level security;
revoke all on public.app_setting_log from anon, authenticated;

-- Each run of a scheduled job: when, whether it worked, and one line on what it did.
create table public.job_run (
  id bigint generated always as identity primary key,
  job text not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  detail text,
  started_by uuid               -- empty when the clock started it
);
create index job_run_job_idx on public.job_run (job, started_at desc);
alter table public.job_run enable row level security;
revoke all on public.job_run from anon, authenticated;
