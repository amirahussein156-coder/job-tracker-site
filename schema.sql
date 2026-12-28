-- ------------------------------------------------------------------
-- Job tracker — schema
-- Paste this whole file into the Supabase SQL editor and run it once.
-- Safe to run twice: everything is guarded.
-- ------------------------------------------------------------------

create extension if not exists pgcrypto;

-- Status is a closed list, so a typo cannot create a new state.
do $$
begin
  create type public.application_status as enum
    ('applied', 'replied', 'interview', 'rejected', 'no_answer');
exception
  when duplicate_object then null;
end $$;

create table if not exists public.applications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid()
                references auth.users (id) on delete cascade,
  company     text not null check (length(trim(company)) > 0),
  role        text not null check (length(trim(role)) > 0),
  job_url     text,
  location    text,
  applied_on  date not null default current_date,
  cv_name     text,
  status      public.application_status not null default 'applied',
  notes       text,
  reference   text,
  answers     jsonb not null default '[]'::jsonb,
  cv_path     text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Older projects: add the column if it is not there yet.
alter table public.applications
  add column if not exists answers jsonb not null default '[]'::jsonb;

create index if not exists applications_user_applied_idx
  on public.applications (user_id, applied_on desc);

-- ------------------------------------------------------------------
-- CV storage: a private bucket, one folder per user.
-- Nothing in it is public; a signed-in user can only reach their own folder.
insert into storage.buckets (id, name, public)
values ('cvs', 'cvs', false)
on conflict (id) do nothing;

drop policy if exists "own cvs read" on storage.objects;
create policy "own cvs read" on storage.objects
  for select to authenticated
  using (bucket_id = 'cvs' and name like auth.uid()::text || '/%');

drop policy if exists "own cvs insert" on storage.objects;
create policy "own cvs insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'cvs' and name like auth.uid()::text || '/%');

-- ------------------------------------------------------------------
-- Row Level Security: a signed-in user sees only their own rows.
-- The anon key alone (no session) can read and write nothing.
-- ------------------------------------------------------------------
alter table public.applications enable row level security;

drop policy if exists "own applications" on public.applications;
create policy "own applications"
  on public.applications
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ------------------------------------------------------------------
-- updated_at maintains itself
-- ------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists applications_touch_updated_at on public.applications;
create trigger applications_touch_updated_at
  before update on public.applications
  for each row execute function public.touch_updated_at();

-- ------------------------------------------------------------------
-- PostgREST needs explicit privileges on top of RLS
-- ------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.applications to authenticated;
grant usage on type public.application_status to authenticated;


-- ------------------------------------------------------------------
-- Added 29 Dec: the job description fields.
-- Table grants already cover new columns; RLS is unchanged.
-- ------------------------------------------------------------------
alter table public.applications
  add column if not exists employment_type text,
  add column if not exists work_arrangement text,
  add column if not exists required_skills text,
  add column if not exists experience_level text,
  add column if not exists ats_score numeric,
  add column if not exists ats_tool text,
  add column if not exists job_description text;
