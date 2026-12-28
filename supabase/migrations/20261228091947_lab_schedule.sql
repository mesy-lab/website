begin;

create table mesy_private.calendar_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references mesy_private.members on delete cascade,
  kind text not null check(kind in ('lab','trip','project','deadline','other','full','am','pm')),
  title text not null check(length(title) between 1 and 140),
  first_day date not null,
  last_day date not null,
  begins time, finishes time,
  place text not null default '' check(length(place)<=120),
  details text not null default '' check(length(details)<=1000),
  weeks int not null default 1 check(weeks between 1 and 52),
  status text not null check(status in ('pending','approved','rejected','cancelled')),
  reason text not null default '' check(length(reason)<=400),
  decision text not null default '' check(length(decision)<=400),
  reviewer uuid, decided_at timestamptz,
  created_at timestamptz not null default now(),
  revision int not null default 1,
  synced int not null default 0,
  check (first_day between date '2000-01-01' and date '2100-12-31'
    and last_day between first_day and first_day+365),
  check (weeks=1 or first_day=last_day),
  check ((begins is null and finishes is null) or
    (begins is not null and finishes is not null and begins<time '24:00' and finishes<time '24:00'
     and (first_day<last_day or finishes>begins)))
);
create index calendar_by_owner on mesy_private.calendar_items(owner_id,first_day);
create table mesy_private.term_allowance (
  member_id uuid references mesy_private.members on delete cascade,
  term date check(extract(month from term) in (3,9) and extract(day from term)=1),
  days numeric not null check(days between 0 and 180 and days*2=trunc(days*2)),
  primary key(member_id,term)
);
create table mesy_private.lab_holidays (day date primary key);
create table mesy_private.schedule_settings (singleton boolean primary key default true check(singleton), auto_approve boolean not null default false);
insert into mesy_private.schedule_settings default values;
alter table mesy_private.calendar_items enable row level security;
alter table mesy_private.term_allowance enable row level security;
alter table mesy_private.lab_holidays enable row level security;
alter table mesy_private.schedule_settings enable row level security;
revoke all on mesy_private.calendar_items, mesy_private.term_allowance, mesy_private.lab_holidays, mesy_private.schedule_settings from public,anon,authenticated;

-- Initial Korean holiday calendar through the end of academic year 2027.
insert into mesy_private.lab_holidays select unnest(array[
 '2026-01-01','2026-02-16','2026-02-17','2026-02-18','2026-03-01','2026-03-02','2026-05-01','2026-05-05','2026-05-24','2026-05-25',
 '2026-06-03','2026-06-06','2026-07-17','2026-08-15','2026-08-17','2026-09-24','2026-09-25','2026-09-26','2026-10-03','2026-10-05','2026-10-09','2026-12-25',
 '2027-01-01','2027-02-06','2027-02-07','2027-02-08','2027-02-09','2027-03-01','2027-05-01','2027-05-03','2027-05-05','2027-05-13','2027-06-06',
 '2027-07-17','2027-07-19','2027-08-15','2027-08-16','2027-09-14','2027-09-15','2027-09-16','2027-10-03','2027-10-04','2027-10-09','2027-10-11','2027-12-25','2027-12-27',
 '2028-01-01','2028-01-26','2028-01-27','2028-01-28'
]::date[]);

create function mesy_private.leave_days(a date,b date) returns table(day date,term date)
language sql stable set search_path='' as $$
  select d, make_date(extract(year from d)::int - (extract(month from d)<3)::int,
    case when extract(month from d) between 3 and 8 then 3 else 9 end,1)
  from (select a+i d from generate_series(0,b-a) i) dates
  where extract(isodow from d)<=5 and not exists(select from mesy_private.lab_holidays h where h.day=d);
$$;
revoke all on function mesy_private.leave_days(date,date) from public,anon,authenticated;

create function mesy_private.schedule_rpc(action text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me jsonb := mesy_private.document_user();
  uid uuid := auth.uid();
  manage boolean := me->>'role' in ('admin','manager');
  today date := (now() at time zone 'Asia/Seoul')::date;
  x mesy_private.calendar_items%rowtype;
  target uuid := (payload->>'id')::uuid;
  person uuid;
  k text := payload->>'kind';
  a date := (payload->>'first_day')::date;
  b date := (payload->>'last_day')::date;
  automatic boolean;
  item_status text;
begin
  if action='access' then return jsonb_build_object('active',true); end if;
  -- Serialize edits, approvals and changes to holidays so simultaneous requests cannot overdraw a term.
  if action is distinct from 'list' then
    perform 1 from mesy_private.schedule_settings for update;
  end if;
  select auto_approve into automatic from mesy_private.schedule_settings;
  if action in ('allowance','holiday','mode') then
    if me->>'role' is distinct from 'admin' then raise insufficient_privilege; end if;
    if action='allowance' then
      person := (payload->>'member_id')::uuid;
      insert into mesy_private.term_allowance values(person,(payload->>'term')::date,(payload->>'days')::numeric)
        on conflict(member_id,term) do update set days=excluded.days;
    elsif action='mode' then
      update mesy_private.schedule_settings set auto_approve=(payload->>'auto')::boolean returning auto_approve into automatic;
    elsif (payload->>'remove')::boolean then
      delete from mesy_private.lab_holidays where day=a;
    else
      insert into mesy_private.lab_holidays values(a) on conflict do nothing;
    end if;
  elsif action in ('event','apply','approve','reject','cancel') then
    if target is not null then
      select * into x from mesy_private.calendar_items where id=target and revision=(payload->>'revision')::int for update;
      if not found or x.status not in ('approved','pending') then raise exception 'stale_item'; end if;
    elsif action not in ('apply','event') then raise exception 'stale_item'; end if;
    if action='event' then
      if k not in ('trip','project','lab','deadline','other') or (not manage and k<>'trip')
        or (target is not null and (x.kind in ('full','am','pm') or (not manage and (x.kind<>'trip' or x.owner_id<>uid))
          or x.kind<>k)) then raise insufficient_privilege; end if;
      insert into mesy_private.calendar_items as c(id,owner_id,kind,title,first_day,last_day,begins,finishes,place,details,weeks,status)
      values(coalesce(target,gen_random_uuid()),uid,k,trim(payload->>'title'),a,b,(payload->>'begins')::time,(payload->>'finishes')::time,
        coalesce(payload->>'place',''),coalesce(payload->>'details',''),coalesce((payload->>'weeks')::int,1),'approved')
      on conflict(id) do update set title=excluded.title,first_day=a,last_day=b,begins=excluded.begins,finishes=excluded.finishes,
        place=excluded.place,details=excluded.details,weeks=excluded.weeks,revision=c.revision+1;
    elsif action='apply' then
      if k not in ('full','am','pm') or (target is not null and (x.status<>'pending' or x.owner_id<>uid))
        then raise insufficient_privilege; end if;
      if a<today or b<a or b-a>90 or (k<>'full' and a<>b) then raise exception 'invalid_leave'; end if;
      if not exists(select from mesy_private.leave_days(a,b)) then raise exception 'no_workday'; end if;
      if exists(select from mesy_private.calendar_items c
        where c.id is distinct from target and c.owner_id=uid and c.status in ('pending','approved')
        and c.kind in ('full','am','pm') and (k='full' or c.kind in ('full',k))
        and a<=c.last_day and b>=c.first_day) then raise exception 'overlap_leave'; end if;
      item_status := case when automatic then 'approved' else 'pending' end;
      insert into mesy_private.calendar_items as c(id,owner_id,kind,title,first_day,last_day,status,reason)
        values(coalesce(target,gen_random_uuid()),uid,k,case k when 'am' then '오전 반차' when 'pm' then '오후 반차' else '휴가' end,
          a,b,item_status,trim(coalesce(payload->>'reason','')))
        on conflict(id) do update set kind=k,title=excluded.title,first_day=a,last_day=b,status=item_status,
          reason=excluded.reason,revision=c.revision+1;
    elsif action='cancel' then
      if (not manage and (x.owner_id<>uid or x.kind not in ('trip','full','am','pm')))
        or (x.kind in ('full','am','pm') and x.status='approved' and x.first_day<today and not manage)
        then raise insufficient_privilege; end if;
      update mesy_private.calendar_items set status='cancelled',reviewer=uid,decided_at=now(),
        synced=case when status='pending' then revision+1 else synced end,revision=revision+1 where id=target;
    else
      if not manage or x.status<>'pending' or x.owner_id=uid then raise insufficient_privilege; end if;
      if action='approve' and not exists(select from mesy_private.members where id=x.owner_id and status='active')
        then raise exception 'inactive_owner'; end if;
      if action='reject' and coalesce(trim(payload->>'decision'),'')='' then raise exception 'decision_required'; end if;
      update mesy_private.calendar_items set status=case action when 'approve' then 'approved' else 'rejected' end,
        decision=trim(coalesce(payload->>'decision','')),reviewer=uid,decided_at=now(),revision=revision+1 where id=target;
    end if;
  elsif action is distinct from 'list' then raise exception 'unknown_action'; end if;

  if action in ('allowance','apply','approve','holiday') then
    if exists(select from mesy_private.calendar_items c
      where c.status in ('approved','pending') and c.kind in ('full','am','pm')
      and not exists(select from mesy_private.leave_days(c.first_day,c.last_day))) then raise exception 'no_workday'; end if;
    if exists(select from mesy_private.calendar_items c
      cross join lateral mesy_private.leave_days(c.first_day,c.last_day) d
      left join mesy_private.term_allowance t on t.member_id=c.owner_id and t.term=d.term
      where c.kind in ('full','am','pm') and c.status in ('approved','pending')
      group by c.owner_id,d.term,t.days
      having sum(case when c.kind='full' then 1 else 0.5 end)>coalesce(t.days,7)) then raise exception 'leave_limit'; end if;
  end if;
  return jsonb_build_object('today',today,'auto',automatic,
    'members',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by name,id)
      from mesy_private.members where status='active'),'[]'),
    'holidays',coalesce((select jsonb_agg(day order by day) from mesy_private.lab_holidays),'[]'),
    'allowances',coalesce((select jsonb_agg(to_jsonb(t)) from mesy_private.term_allowance t where manage or member_id=uid),'[]'),
    'items',coalesce((select jsonb_agg((to_jsonb(c)-'reason'-'decision'-'reviewer'-'decided_at'-'created_at'-'synced'-'lease_until') ||
      jsonb_build_object('name',m.name,'dirty',c.revision>c.synced and c.status='approved') ||
      case when manage or c.owner_id=uid then jsonb_build_object('reason',c.reason,'decision',c.decision,'reviewer',c.reviewer,'decided_at',c.decided_at) else '{}'::jsonb end
      order by c.first_day desc,c.created_at desc)
      from mesy_private.calendar_items c join mesy_private.members m on m.id=c.owner_id
      where c.status='approved' or ((manage or c.owner_id=uid) and c.kind in ('full','am','pm'))),'[]'));
end;
$$;

create function public.lab_schedule(action text,payload jsonb default '{}')
returns jsonb language sql security invoker set search_path='' as $$
  select mesy_private.schedule_rpc(action,payload);
$$;
revoke all on function public.lab_schedule(text,jsonb),mesy_private.schedule_rpc(text,jsonb) from public,anon,authenticated;
grant execute on function public.lab_schedule(text,jsonb),mesy_private.schedule_rpc(text,jsonb) to authenticated;

-- Only the Edge Function may dequeue. Deliberately exclude all leave notes.
alter table mesy_private.calendar_items add column lease_until timestamptz;
create function mesy_private.calendar_flush(ack uuid,version int)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  jobs jsonb;
begin
  if ack is not null then
    update mesy_private.calendar_items set synced=greatest(synced,least(version,revision)),lease_until=null where id=ack;
    return 'true'::jsonb;
  end if;
  with batch as (
    select id from mesy_private.calendar_items where status in ('approved','cancelled') and revision>synced
      and (lease_until is null or lease_until<now()) order by created_at limit 10 for update skip locked
  ), claimed as (
    update mesy_private.calendar_items c set lease_until=now()+interval '2 minutes'
      from batch where c.id=batch.id returning c.*
  ) select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'revision',c.revision,'owner_id',c.owner_id,
    'name',m.name,'kind',c.kind,'status',c.status,'title',c.title,'first_day',c.first_day,'last_day',c.last_day,
    'begins',c.begins,'finishes',c.finishes,'weeks',c.weeks,'place',c.place,'details',c.details)),'[]')
    into jobs from claimed c join mesy_private.members m on m.id=c.owner_id;
  return jobs;
end;
$$;
create function public.lab_calendar_flush(ack uuid default null,version int default null)
returns jsonb language sql security invoker set search_path='' as $$
  select mesy_private.calendar_flush(ack,version);
$$;
revoke all on function public.lab_calendar_flush(uuid,int),mesy_private.calendar_flush(uuid,int) from public,anon,authenticated;
grant usage on schema mesy_private to service_role;
grant execute on function public.lab_calendar_flush(uuid,int),mesy_private.calendar_flush(uuid,int) to service_role;
commit;
