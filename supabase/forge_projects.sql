-- Plugin Forge: per-user cloud projects
-- Run once in Supabase → SQL Editor.
create extension if not exists pgcrypto;

create table if not exists public.forge_projects (
  id          uuid primary key default gen_random_uuid(),
  discord_id  text        not null,
  name        text        not null,
  data        jsonb       not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists forge_projects_owner_idx
  on public.forge_projects (discord_id, updated_at desc);

-- Lock the table: RLS on with NO policies, so the public anon key used by the
-- website can neither read nor write it. Only /api/forge (service role) can.
alter table public.forge_projects enable row level security;
revoke all on public.forge_projects from anon, authenticated;
