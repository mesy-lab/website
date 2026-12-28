begin;

-- Keep this schema out of PostgREST's exposed schemas.
create schema mesy_private;
revoke all on schema mesy_private from public, anon, authenticated;
grant usage on schema mesy_private to authenticated;

create table mesy_private.members (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (length(name) <= 60 and name ~ '[^[:space:]]'),
  status text not null default 'pending' check (status in ('pending','active','disabled')),
  role text not null default 'member' check (role in ('member','manager','admin')),
  english_name text not null default '' check (length(english_name) <= 100),
  student_id text not null default '' check (length(student_id) <= 30),
  affiliation text not null default '' check (length(affiliation) <= 100),
  program text not null default '' check (length(program) <= 50),
  phone text not null default '' check (length(phone) <= 30),
  requested_at timestamptz not null default now(),
  check (role <> 'admin' or status = 'active')
);
alter table mesy_private.members enable row level security;
revoke all on mesy_private.members from public, anon, authenticated;

-- All calls recheck the caller's identity and current membership. No role or
-- membership status is taken from client metadata or cached token claims.
create function mesy_private.portal(action text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  account text;
  me mesy_private.members%rowtype;
  target mesy_private.members%rowtype;
begin
  select u.email into account from auth.users u
    where u.id = caller and u.email_confirmed_at is not null
      and u.raw_app_meta_data->>'provider' = 'google'
      and exists (select 1 from auth.identities i
        where i.user_id = caller and i.provider = 'google'
          and lower(i.identity_data->>'email') = lower(u.email));
  if account is null then
    raise insufficient_privilege using message = 'Google account required';
  end if;

  if action = 'request' then
    insert into mesy_private.members (id, name) values (caller, trim(payload->>'name'))
      on conflict (id) do nothing;
  end if;
  select * into me from mesy_private.members where id = caller;

  if action in ('state', 'request') then
    if me.status = 'active' then
      return to_jsonb(me) || jsonb_build_object('email', account);
    end if;
    return jsonb_build_object('status', coalesce(me.status, 'new'), 'email', account);
  end if;

  if me.status is distinct from 'active' then
    raise insufficient_privilege using message = 'Active membership required';
  end if;
  if action = 'profile' then
    update mesy_private.members set
      name = trim(payload->>'name'),
      english_name = trim(payload->>'english_name'),
      student_id = trim(payload->>'student_id'),
      affiliation = trim(payload->>'affiliation'),
      program = trim(payload->>'program'),
      phone = trim(payload->>'phone')
    where id = caller and status = 'active' returning * into strict me;
    return to_jsonb(me) || jsonb_build_object('email', account);
  end if;

  if me.role <> 'admin' then
    raise insufficient_privilege using message = 'Administrator required';
  end if;
  if action = 'members' then
    -- Never disclose private profile fields to reviewers.
    return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', m.id, 'name', m.name, 'email', u.email, 'status', m.status,
      'role', m.role, 'requested_at', m.requested_at
    ) order by (m.status = 'pending') desc, m.requested_at desc), '[]'::jsonb)
    from mesy_private.members m join auth.users u on u.id = m.id);
  end if;

  -- Admin appointments and removal are reserved for the database owner.
  select * into strict target from mesy_private.members
    where id = (payload->>'id')::uuid and role <> 'admin' for update;
  if action = 'approve' and target.status in ('pending', 'disabled') then
    update mesy_private.members set status = 'active', role = 'member' where id = target.id;
  elsif action = 'disable' and target.status in ('active', 'pending') then
    update mesy_private.members set status = 'disabled', role = 'member' where id = target.id;
  elsif action = 'set_role' and target.status = 'active' and payload->>'role' in ('manager', 'member') then
    update mesy_private.members set role = payload->>'role' where id = target.id;
  else
    raise exception 'Invalid membership change';
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

create function public.lab_portal(action text, payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select mesy_private.portal(action, payload);
$$;
revoke all on function mesy_private.portal(text,jsonb), public.lab_portal(text,jsonb) from public, anon, authenticated;
grant execute on function mesy_private.portal(text,jsonb), public.lab_portal(text,jsonb) to authenticated;
commit;
