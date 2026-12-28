begin;

create table mesy_private.projects (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) <= 240 and title ~ '[^[:space:]]'),
  code text not null check (length(code) <= 80 and code ~ '[^[:space:]]'),
  investigator text not null check (length(investigator) <= 100 and investigator ~ '[^[:space:]]'),
  sponsor text not null default '' check (length(sponsor) <= 160),
  starts_on date not null,
  ends_on date not null,
  notes text not null default '' check (length(notes) <= 4000),
  archived boolean not null default false,
  revision integer not null default 1,
  check (starts_on >= date '1900-01-01' and ends_on <= date '9999-12-31' and ends_on >= starts_on)
);
create unique index projects_code_unique on mesy_private.projects (lower(trim(code)));
create table mesy_private.project_members (
  project_id uuid references mesy_private.projects(id) on delete cascade,
  member_id uuid references mesy_private.members(id) on delete cascade,
  primary key (project_id, member_id)
);
create index project_members_by_user on mesy_private.project_members (member_id, project_id);
alter table mesy_private.projects enable row level security;
alter table mesy_private.project_members enable row level security;
revoke all on mesy_private.projects, mesy_private.project_members from public, anon, authenticated;

-- Only this private function can access the tables. Reuse the portal's verified
-- Google identity and live membership check on every read and write.
create function mesy_private.projects_rpc(action text, payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me jsonb := mesy_private.portal('state', '{}'::jsonb);
  can_manage boolean := me->>'role' in ('admin','manager');
  target uuid;
  assignees uuid[];
  roster jsonb := '[]'::jsonb;
  items jsonb;
begin
  if auth.uid() is null or me->>'status' is distinct from 'active' then
    raise insufficient_privilege using message = 'Active membership required';
  end if;
  if action is distinct from 'list' and can_manage is not true then
    raise insufficient_privilege using message = 'Project manager required';
  end if;

  if action in ('save','archive','restore') then
    target := (payload->>'id')::uuid;
    if target is not null then
      perform 1 from mesy_private.projects p
        where p.id = target and p.revision = (payload->>'revision')::integer
          and p.archived = (action = 'restore') for update;
      if not found then raise exception 'project_conflict'; end if;
    elsif action <> 'save' then
      raise exception 'project_conflict';
    end if;

    if action = 'save' then
      if jsonb_typeof(payload->'participants') is distinct from 'array' then
        raise exception 'invalid_participants';
      end if;
      assignees := array(select distinct value::uuid from jsonb_array_elements_text(payload->'participants'));
      perform 1 from mesy_private.members where id = any(assignees) and status = 'active' for share;
      if (select count(*) from mesy_private.members where id = any(assignees) and status = 'active')
          <> cardinality(assignees) then raise exception 'invalid_participants'; end if;

      if target is null then
        insert into mesy_private.projects(title,code,investigator,sponsor,starts_on,ends_on,notes)
          values (trim(payload->>'title'),trim(payload->>'code'),trim(payload->>'investigator'),
            trim(coalesce(payload->>'sponsor','')),(payload->>'starts_on')::date,
            (payload->>'ends_on')::date,trim(coalesce(payload->>'notes','')))
          returning id into target;
      else
        update mesy_private.projects set
          title = trim(payload->>'title'), code = trim(payload->>'code'),
          investigator = trim(payload->>'investigator'), sponsor = trim(coalesce(payload->>'sponsor','')),
          starts_on = (payload->>'starts_on')::date, ends_on = (payload->>'ends_on')::date,
          notes = trim(coalesce(payload->>'notes','')), revision = revision + 1
          where id = target;
        delete from mesy_private.project_members where project_id = target;
      end if;
      insert into mesy_private.project_members(project_id,member_id) select target, unnest(assignees);
    else
      update mesy_private.projects set archived = (action = 'archive'), revision = revision + 1
        where id = target;
    end if;
  elsif action is distinct from 'list' then
    raise exception 'invalid_project_action';
  end if;

  if can_manage then
    select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'email',u.email)
      order by m.name,u.email),'[]'::jsonb) into roster
      from mesy_private.members m join auth.users u on u.id=m.id where m.status='active';
  end if;
  select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object('participants',(
    select coalesce(jsonb_agg(jsonb_build_object('name',m.name) ||
      case when can_manage then jsonb_build_object('id',m.id) else '{}'::jsonb end
      order by m.name,m.id),'[]'::jsonb)
    from mesy_private.project_members pm join mesy_private.members m on pm.member_id=m.id
    where pm.project_id=p.id and m.status='active'
  )) order by p.ends_on desc,p.code),'[]'::jsonb) into items
  from mesy_private.projects p
  where can_manage or (not p.archived and exists (
    select 1 from mesy_private.project_members pm where pm.project_id=p.id and pm.member_id=auth.uid()
  ));
  return jsonb_build_object('projects',items,'roster',roster,'changed',target);
end;
$$;

create function public.lab_projects(action text, payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
  select mesy_private.projects_rpc(action,payload);
$$;
revoke all on function mesy_private.projects_rpc(text,jsonb), public.lab_projects(text,jsonb)
  from public, anon, authenticated;
grant execute on function mesy_private.projects_rpc(text,jsonb), public.lab_projects(text,jsonb)
  to authenticated;
commit;
