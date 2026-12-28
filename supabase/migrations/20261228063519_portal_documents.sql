begin;

create table mesy_private.signatures (
  member uuid primary key references mesy_private.members on delete cascade,
  signer text not null,
  revision uuid not null default gen_random_uuid(),
  registered timestamptz not null default now(),
  png bytea not null check (octet_length(png) between 45 and 786432)
);

create table mesy_private.equipment_requests (
  id uuid primary key default gen_random_uuid(),
  author uuid not null references mesy_private.members on delete cascade,
  created timestamptz not null default now(),
  status text not null default 'uploading' check (status in ('uploading','pending','withdrawn','rejected','approved')),
  summary jsonb not null,
  draft jsonb not null,
  decided timestamptz,
  actor uuid,
  reason text,
  batch uuid,
  revision uuid
);
create index equipment_by_author on mesy_private.equipment_requests(author,created desc);

create table mesy_private.signature_events (
  at timestamptz not null default now(), actor uuid not null, member uuid not null,
  revision uuid not null, kind text not null, copies int not null, request_id uuid
);
alter table mesy_private.signatures enable row level security;
alter table mesy_private.equipment_requests enable row level security;
alter table mesy_private.signature_events enable row level security;
revoke all on mesy_private.signatures, mesy_private.equipment_requests, mesy_private.signature_events
  from public, anon, authenticated;

-- Google identity and live membership are resolved by the existing portal,
-- including on every Storage access. A logged-out session cannot issue a signature.
create function mesy_private.document_user() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  me jsonb := mesy_private.portal('state','{}');
begin
  if me->>'status' is distinct from 'active' or not exists (
    select 1 from auth.sessions s where s.user_id=auth.uid() and s.id=(auth.jwt()->>'session_id')::uuid
  ) then raise insufficient_privilege; end if;
  return me || jsonb_build_object('review',me->>'role'='admin' and me->>'name'='박지혁'
    and lower(me->>'email')='jihyuk@hanyang.ac.kr');
end;
$$;

insert into storage.buckets (id,name,public,file_size_limit,allowed_mime_types)
values ('lab-equipment','lab-equipment',false,6291456,array['image/png','application/octet-stream']);

-- Immutable slots: a member can only insert declared photos before submission.
-- The reviewer can only insert completed reports into the current signing batch.
create function mesy_private.document_slot(path text,writing boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  me jsonb;
  r mesy_private.equipment_requests%rowtype;
  n int;
begin
  if path !~ '^[0-9a-f-]{36}/(photo|[0-9a-f-]{36})/([1-9]|1[0-9]|20)$' then return false; end if;
  me := mesy_private.document_user();
  select * into r from mesy_private.equipment_requests where id=split_part(path,'/',1)::uuid;
  n := split_part(path,'/',3)::int;
  if not found or n>jsonb_array_length(r.draft->'items') then return false; end if;
  if split_part(path,'/',2)='photo' then
    if (r.draft->'items'->(n-1)->>'photo') is distinct from 'true' then return false; end if;
    if writing then return r.author=auth.uid() and r.status='uploading'; end if;
    return r.author=auth.uid() or (r.status<>'uploading' and (me->>'review')::boolean);
  end if;
  if r.batch is null or split_part(path,'/',2)<>r.batch::text then return false; end if;
  if writing then return (me->>'review')::boolean and r.status='pending' and r.author<>auth.uid(); end if;
  return r.status='approved' and (r.author=auth.uid() or (me->>'review')::boolean);
end;
$$;
create policy lab_equipment_read on storage.objects for select to authenticated
using (bucket_id='lab-equipment' and mesy_private.document_slot(name,false));
create policy lab_equipment_add on storage.objects for insert to authenticated
with check (bucket_id='lab-equipment' and mesy_private.document_slot(name,true));

-- No raw client document or arbitrary fields are accepted for the HWP generator.
create function mesy_private.check_report(d jsonb) returns bigint
language plpgsql immutable set search_path='' as $$
declare
  c jsonb := d->'common';
  item jsonb;
  total bigint := 0;
begin
  if jsonb_typeof(c) is distinct from 'object' or jsonb_typeof(d->'items') is distinct from 'array'
    or octet_length(d::text)>150000 or jsonb_array_length(d->'items') not between 1 and 20
    or not (c ?& array['project','sponsor','phone','place','investigator','start','end','reported'])
    or c->>'investigator'<>'박지혁' or btrim(c->>'project')='' or btrim(c->>'place')=''
    or btrim(c->>'sponsor')='' or c->>'phone' !~ '[0-9]'
    or exists(select from jsonb_each(c) where jsonb_typeof(value)<>'string' or length(value#>>'{}')>240
      or (value#>>'{}') ~ '[[:cntrl:]]' or key<>all(string_to_array(
        'project code start end investigator sponsor manager phone college department team reported place room space unit fund',' ')))
    or exists(select from unnest(array['start','end','reported']) k where c->>k !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or (c->>k)::date is null) or (c->>'start')::date>(c->>'end')::date
    or coalesce(c->>'fund','') not in ('','정부연구비','산업체연구비')
  then raise exception 'invalid report'; end if;
  for item in select * from jsonb_array_elements(d->'items') loop
    if jsonb_typeof(item)<>'object' or not (item ?& array['name','model','kind','amount','acquired','photo'])
      or jsonb_typeof(item->'photo')<>'boolean'
      or btrim(item->>'name')='' or btrim(item->>'model')=''
      or item->>'kind' not in ('기계기구','집기·비품','소프트웨어')
      or item->>'amount' !~ '^[1-9][0-9]{0,11}$'
      or item->>'acquired' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (item->>'acquired')::date is null
      or coalesce(item->>'years','') !~ '^[0-9]{0,3}$'
      or coalesce(item->>'exemption','') not in ('','예','아니오','해당 없음')
      or exists(select from jsonb_each(item-'photo') where jsonb_typeof(value)<>'string'
        or length(value#>>'{}')>80 or (value#>>'{}') ~ '[[:cntrl:]]' or key<>all(string_to_array(
          'kind name english title model amount acquired manufacturer country supplier businessNo asset purpose route years exemption importNo',' ')))
    then raise exception 'invalid item'; end if;
    total := total+(item->>'amount')::bigint;
  end loop;
  return total;
end;
$$;

create function mesy_private.documents(action text,p jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  me jsonb := mesy_private.document_user();
  uid uuid := auth.uid();
  review boolean := (me->>'review')::boolean;
  s mesy_private.signatures%rowtype;
  r mesy_private.equipment_requests%rowtype;
  d jsonb;
  total bigint;
  img bytea;
  target uuid;
  copies int;
  info jsonb;
begin
  if action='signatures' then
    return (select coalesce(jsonb_agg(jsonb_build_object('name',m.name,'email',u.email,
      'id',m.id,'version',sig.revision) order by m.name),'[]'::jsonb)
      from mesy_private.signatures sig join mesy_private.members m on sig.member=m.id
      join auth.users u on u.id=m.id where m.status='active' and m.name=sig.signer
        and (m.id=uid or me->>'role'='admin'));
  elsif action='mine' then
    select * into s from mesy_private.signatures where member=uid;
    if not found then return null; end if;
    return jsonb_build_object('name',s.signer,'registered',s.registered,'image',replace(encode(s.png,'base64'),chr(10),''));
  elsif action='save' then
    if p->>'consent' is distinct from 'self-and-admin' or coalesce(length(p->>'image'),0) not between 60 and 1048576
      then raise exception 'invalid signature'; end if;
    img := decode(p->>'image','base64');
    if substring(img from 1 for 16)<>decode('89504e470d0a1a0a0000000d49484452','hex')
      or substring(img from 17 for 4) not between decode('00000001','hex') and decode('00000800','hex')
      or substring(img from 21 for 4) not between decode('00000001','hex') and decode('00000600','hex')
      or right(encode(substring(img from octet_length(img)-11),'hex'),24)<>'0000000049454e44ae426082'
      then raise exception 'invalid signature'; end if;
    insert into mesy_private.signatures(member,signer,png) values(uid,me->>'name',img)
      on conflict(member) do update set png=excluded.png,signer=excluded.signer,registered=now(),revision=gen_random_uuid()
      returning * into s;
  elsif action='remove' then
    if p->>'confirm' is distinct from 'remove-mine' then raise insufficient_privilege; end if;
    delete from mesy_private.signatures where member=uid returning * into strict s;
  elsif action='use' then
    target := (p->>'id')::uuid;
    copies := (p->>'count')::int;
    if (target<>uid and (me->>'role'<>'admin' or p->'confirmed' is distinct from 'true'::jsonb))
      or coalesce(p->>'kind','') not in ('receipt','equipment')
      or coalesce(copies,0) not between 1 and (case when p->>'kind'='receipt' then 10 else 20 end)
      then raise insufficient_privilege; end if;
    select sig.* into s from mesy_private.signatures sig join mesy_private.members m on sig.member=m.id
      where m.status='active' and sig.member=target and sig.signer=m.name and sig.signer=p->>'name'
      and sig.revision=(p->>'version')::uuid for share;
    if not found then raise insufficient_privilege; end if;
    insert into mesy_private.signature_events values (now(),uid,target,s.revision,p->>'kind',copies,null);
    return jsonb_build_object('image',replace(encode(s.png,'base64'),chr(10),''));
  end if;
  if action in ('save','remove') then
    insert into mesy_private.signature_events values(now(),uid,uid,s.revision,action,0,null);
    return '{"ok":true}';
  end if;

  if action='list' then
    return jsonb_build_object('review',review,'rows',(select coalesce(jsonb_agg(
      q.summary || jsonb_build_object('id',q.id,'status',q.status,'at',q.decided,'reason',q.reason)
      order by (q.status='pending') desc,q.created desc),'[]'::jsonb)
      from mesy_private.equipment_requests q where q.status<>'uploading' and (review or q.author=uid)));
  elsif action='begin' then
    if review then raise insufficient_privilege; end if;
    if (select count(*) from mesy_private.equipment_requests where author=uid and status='uploading'
       and created>now()-interval '1 hour')>=10 then raise exception 'too many uploads'; end if;
    d := jsonb_build_object('common',p->'common','items',p->'items');
    total := mesy_private.check_report(d);
    insert into mesy_private.equipment_requests(author,draft,summary) values(uid,d,
      jsonb_build_object('author',me->>'name','email',me->>'email','created',now(),
        'project',d->'common'->>'project','count',jsonb_array_length(d->'items'),
        'first',d->'items'->0->>'name','total',total)) returning * into r;
    return jsonb_build_object('id',r.id);
  end if;

  select * into r from mesy_private.equipment_requests
    where id=(p->>'id')::uuid and (author=uid or review) for update;
  if not found then raise insufficient_privilege; end if;
  copies := jsonb_array_length(r.draft->'items');
  if action='submit' and r.status='uploading' and r.author=uid then
    if exists(select from generate_series(1,copies) n
        where r.draft->'items'->(n-1)->>'photo'='true' and not exists(
          select from storage.objects o where o.bucket_id='lab-equipment'
          and o.name=r.id::text||'/photo/'||n and o.owner_id=uid::text and o.metadata->>'mimetype'='image/png'
          and (o.metadata->>'size')::int between 45 and 4500000))
      then raise exception 'missing photo'; end if;
    update mesy_private.equipment_requests set status='pending' where id=r.id;
    return jsonb_build_object('id',r.id);
  end if;
  if r.status='uploading' then raise insufficient_privilege; end if;
  info := r.summary || jsonb_build_object('id',r.id,'status',r.status,'at',r.decided,'reason',r.reason);
  if action='detail' then
    if review and r.status='pending' then
      select * into s from mesy_private.signatures where member=uid and signer=me->>'name';
      info := info || jsonb_build_object('signatureVersion',s.revision);
    end if;
    return info || r.draft;
  elsif action='download' and r.status='approved' then
    return jsonb_build_object('batch',r.batch,'items',r.draft->'items');
  end if;
  if r.status<>'pending' then raise exception 'stale request'; end if;
  if action='withdraw' and r.author=uid then
    r.status := 'withdrawn';
  elsif not review or r.author=uid then raise insufficient_privilege;
  elsif action='reject' and length(btrim(p->>'reason')) between 1 and 300 then
    r.status := 'rejected';
    r.reason := btrim(p->>'reason');
  elsif action in ('prepare','approve') and p->'confirmed'='true'::jsonb then
    perform 1 from mesy_private.members where id=r.author and status='active' for share;
    if not found then raise exception 'inactive author'; end if;
    select * into s from mesy_private.signatures where member=uid and signer=me->>'name'
      and revision=(p->>'signatureVersion')::uuid for share;
    if not found then raise exception 'stale signature'; end if;
    if action='prepare' then
      update mesy_private.equipment_requests set batch=gen_random_uuid(),revision=s.revision where id=r.id returning * into r;
      insert into mesy_private.signature_events values(now(),uid,uid,s.revision,'prepare',copies,r.id);
      return jsonb_build_object('image',replace(encode(s.png,'base64'),chr(10),''),'batch',r.batch);
    end if;
    if r.batch is null or r.batch is distinct from (p->>'batch')::uuid or r.revision is distinct from s.revision
      or exists(select from generate_series(1,copies) n where not exists(
        select from storage.objects o where o.bucket_id='lab-equipment'
        and o.name=r.id::text||'/'||r.batch::text||'/'||n and o.owner_id=uid::text
        and o.metadata->>'mimetype'='application/octet-stream' and (o.metadata->>'size')::int between 1024 and 6291456))
      then raise exception 'incomplete batch'; end if;
    r.status := 'approved';
    insert into mesy_private.signature_events values(now(),uid,uid,s.revision,'approved',copies,r.id);
  else raise insufficient_privilege; end if;
  update mesy_private.equipment_requests set status=r.status,actor=uid,decided=now(),reason=r.reason where id=r.id;
  return jsonb_build_object('status',r.status);
end;
$$;

create function public.lab_documents(action text, payload jsonb default '{}'::jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select mesy_private.documents(action,payload);
$$;
revoke all on function mesy_private.document_user(),mesy_private.check_report(jsonb),
  mesy_private.document_slot(text,boolean),mesy_private.documents(text,jsonb),public.lab_documents(text,jsonb)
  from public,anon,authenticated;
grant execute on function mesy_private.document_slot(text,boolean),mesy_private.documents(text,jsonb),
  public.lab_documents(text,jsonb) to authenticated;
commit;
