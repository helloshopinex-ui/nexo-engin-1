-- ---------------------------------------------------------------------------
-- NEXO Engine — Supabase schema
--
-- Run this once in Supabase → SQL Editor (or `supabase db push`). It creates the
-- workspace tables used by the editor plus the small RPC helpers the client
-- calls. Everything is protected by row level security: a user can only see and
-- touch workspaces they belong to.
--
-- Auth itself (email/password + Google OAuth) is handled by Supabase Auth — no
-- tables or password columns are needed for it.
-- ---------------------------------------------------------------------------

create extension if not exists "pgcrypto";

-- Roles -------------------------------------------------------------------
do $$ begin
  create type workspace_role as enum ('owner', 'editor', 'viewer', 'agent');
exception when duplicate_object then null; end $$;

-- Workspaces --------------------------------------------------------------
create table if not exists public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 80),
  owner_id    uuid not null references auth.users (id) on delete cascade,
  plan        text not null default 'studio' check (plan in ('free', 'studio')),
  created_at  timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id      uuid not null references auth.users (id) on delete cascade,
  role         workspace_role not null default 'editor',
  added_at     timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index if not exists workspace_members_user_idx on public.workspace_members (user_id);

-- Optional: server-side project index so a browser can list its projects from
-- any device. The document itself is stored in `doc` (jsonb).
create table if not exists public.projects (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name         text not null,
  doc          jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now(),
  created_at   timestamptz not null default now()
);

create index if not exists projects_workspace_idx on public.projects (workspace_id);

-- Membership helper -------------------------------------------------------
create or replace function public.is_member(ws uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.workspace_members m
    where m.workspace_id = ws and m.user_id = auth.uid()
  );
$$;

create or replace function public.member_role(ws uuid)
returns workspace_role
language sql stable security definer set search_path = public as $$
  select m.role from public.workspace_members m
  where m.workspace_id = ws and m.user_id = auth.uid();
$$;

create or replace function public.can_write(ws uuid)
returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.member_role(ws) in ('owner', 'editor', 'agent'), false);
$$;

-- RLS ---------------------------------------------------------------------
alter table public.workspaces        enable row level security;
alter table public.workspace_members enable row level security;
alter table public.projects          enable row level security;

drop policy if exists workspaces_read on public.workspaces;
create policy workspaces_read on public.workspaces
  for select using (owner_id = auth.uid() or public.is_member(id));

drop policy if exists workspaces_insert on public.workspaces;
create policy workspaces_insert on public.workspaces
  for insert with check (owner_id = auth.uid());

drop policy if exists workspaces_update on public.workspaces;
create policy workspaces_update on public.workspaces
  for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());

drop policy if exists members_read on public.workspace_members;
create policy members_read on public.workspace_members
  for select using (user_id = auth.uid() or public.is_member(workspace_id));

drop policy if exists members_write on public.workspace_members;
create policy members_write on public.workspace_members
  for all using (public.member_role(workspace_id) = 'owner')
  with check (public.member_role(workspace_id) = 'owner');

drop policy if exists projects_read on public.projects;
create policy projects_read on public.projects
  for select using (public.is_member(workspace_id));

drop policy if exists projects_write on public.projects;
create policy projects_write on public.projects
  for all using (public.can_write(workspace_id))
  with check (public.can_write(workspace_id));

-- RPC: create the first workspace for a new account -----------------------
create or replace function public.create_personal_workspace(workspace_name text)
returns public.workspaces
language plpgsql security definer set search_path = public as $$
declare
  ws public.workspaces;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  -- Idempotent: return the existing workspace if the user already has one.
  select w.* into ws
  from public.workspaces w
  join public.workspace_members m on m.workspace_id = w.id
  where m.user_id = auth.uid() and m.role = 'owner'
  order by w.created_at
  limit 1;

  if found then
    return ws;
  end if;

  insert into public.workspaces (name, owner_id)
  values (coalesce(nullif(trim(workspace_name), ''), 'My Studio'), auth.uid())
  returning * into ws;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws.id, auth.uid(), 'owner')
  on conflict do nothing;

  return ws;
end $$;

-- RPC: invite / remove members by email -----------------------------------
create or replace function public.invite_member(ws uuid, member_email text, member_role workspace_role)
returns void
language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  if public.member_role(ws) <> 'owner' then
    raise exception 'Only the workspace owner can invite members';
  end if;
  if member_role = 'owner' then
    raise exception 'A workspace can only have one owner';
  end if;

  select id into target from auth.users where lower(email) = lower(member_email) limit 1;
  if target is null then
    raise exception 'No account exists for %, invite them to sign up first', member_email;
  end if;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (ws, target, member_role)
  on conflict (workspace_id, user_id) do update set role = excluded.role;
end $$;

create or replace function public.remove_member(ws uuid, member_email text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  target uuid;
begin
  if public.member_role(ws) <> 'owner' then
    raise exception 'Only the workspace owner can remove members';
  end if;

  select id into target from auth.users where lower(email) = lower(member_email) limit 1;
  if target is null then
    return;
  end if;

  delete from public.workspace_members
  where workspace_id = ws and user_id = target and role <> 'owner';
end $$;

-- Grants ------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update on public.workspaces, public.projects to authenticated;
grant select, insert, update, delete on public.workspace_members to authenticated;
grant execute on function public.create_personal_workspace(text) to authenticated;
grant execute on function public.invite_member(uuid, text, workspace_role) to authenticated;
grant execute on function public.remove_member(uuid, text) to authenticated;
