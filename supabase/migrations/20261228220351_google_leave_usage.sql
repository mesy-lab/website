begin;

-- A successful read replaces its entire date window, including deletions.
-- 1 = morning, 2 = afternoon, 3 = both. No titles or reasons stored.
create table mesy_private.google_leave_days (
  owner_id uuid references mesy_private.members on delete cascade,
  day date not null,
  slots integer not null check (slots between 1 and 3),
  primary key(owner_id,day)
);
alter table mesy_private.google_leave_days enable row level security;
revoke all on mesy_private.google_leave_days from public,anon,authenticated;
alter table mesy_private.schedule_settings add column google_read_at timestamptz;

create function mesy_private.sync_google_leave(a date,b date,observed timestamptz,entries jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
declare previous timestamptz;
begin
  if a is null or b is null or b<a or b-a>1464 or observed is null or
     jsonb_typeof(entries) is distinct from 'array' then raise exception 'invalid_snapshot'; end if;
  select google_read_at into previous from mesy_private.schedule_settings for update;
  if observed < previous then return false; end if;
  delete from mesy_private.google_leave_days where day between a and b;
  insert into mesy_private.google_leave_days(owner_id,day,slots)
    select e.owner_id,d::date,bit_or(e.slots)
    from jsonb_to_recordset(entries) e(owner_id uuid, first_day date, last_day date, slots int)
    join mesy_private.members m on m.id=e.owner_id and m.status='active' and m.role<>'admin'
    cross join lateral generate_series(greatest(e.first_day,a)::timestamp,
      least(e.last_day,b)::timestamp,interval '1 day') d
    where e.first_day is not null and e.last_day is not null
    group by e.owner_id,d;
  update mesy_private.schedule_settings set google_read_at=observed;
  return true;
end;
$$;
create function public.lab_google_leave(a date,b date,observed timestamptz,entries jsonb)
returns boolean language sql security invoker set search_path='' as $$
  select mesy_private.sync_google_leave(a,b,observed,entries);
$$;
revoke all on function public.lab_google_leave(date,date,timestamptz,jsonb),
  mesy_private.sync_google_leave(date,date,timestamptz,jsonb) from public,anon,authenticated;
grant execute on function public.lab_google_leave(date,date,timestamptz,jsonb),
  mesy_private.sync_google_leave(date,date,timestamptz,jsonb) to service_role;

-- Merge each half day before checking the allowance, including pending reservations.
create function mesy_private.leave_totals() returns table(person uuid, semester date, days numeric)
language sql stable set search_path='' as $$
  with all_days as (
    select c.owner_id,d.day,d.term,case c.kind when 'am' then 1 when 'pm' then 2 else 3 end as slots
    from mesy_private.calendar_items c
    cross join lateral mesy_private.leave_days(c.first_day,c.last_day) d
    where c.kind in ('full','am','pm') and c.status in ('approved','pending')
    union all
    select g.owner_id,g.day,d.term,g.slots from mesy_private.google_leave_days g
    cross join lateral mesy_private.leave_days(g.day,g.day) d
  ), merged as (
    select owner_id,day,term,bit_or(slots) as slots from all_days group by owner_id,day,term
  )
  select owner_id,term,sum(case when slots=3 then 1 else 0.5 end)
  from merged group by owner_id,term;
$$;
revoke all on function mesy_private.leave_totals() from public,anon,authenticated;

-- Keep the original permission, approval and outbox logic behind a single entry point.
alter function mesy_private.schedule_rpc(text,jsonb) rename to schedule_base;
revoke all on function mesy_private.schedule_base(text,jsonb) from public,anon,authenticated;
create function mesy_private.schedule_rpc(action text,payload jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me jsonb := mesy_private.document_user();
  manage boolean := me->>'role' in ('admin','manager');
  previous jsonb;
  result jsonb;
begin
  if action='access' then
    return jsonb_build_object('active',true,'observed',clock_timestamp(),
      'roster',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'student',role<>'admin'))
        from mesy_private.members where status='active'),'[]'));
  end if;
  if action in ('apply','approve','holiday','allowance') then
    perform 1 from mesy_private.schedule_settings for update;
    select jsonb_object_agg(person::text || '/' || semester::text,days) into previous
      from mesy_private.leave_totals();
  end if;
  result := mesy_private.schedule_base(action,payload);
  -- Existing Google overages must not block unrelated students or other terms.
  if action in ('apply','approve','holiday','allowance') and exists (
    select from mesy_private.leave_totals() l
    left join mesy_private.term_allowance t on t.member_id=l.person and t.term=l.semester
    where l.days>coalesce(t.days,7) and (
      l.days>coalesce((previous->>(l.person::text || '/' || l.semester::text))::numeric,0)
      or (action='allowance' and l.person=(payload->>'member_id')::uuid and l.semester=(payload->>'term')::date)
      or (action='approve' and exists(select from mesy_private.calendar_items c
        where c.id=(payload->>'id')::uuid and c.owner_id=l.person
          and c.first_day<l.semester+interval '6 months' and c.last_day>=l.semester))
    )
  ) then raise exception 'leave_limit'; end if;
  return result || jsonb_build_object('googleDays',coalesce((
    select jsonb_agg(to_jsonb(g) order by g.day desc,g.owner_id) from mesy_private.google_leave_days g
      where manage or g.owner_id=auth.uid()),'[]'));
end;
$$;
revoke all on function mesy_private.schedule_rpc(text,jsonb) from public,anon,authenticated;
grant execute on function mesy_private.schedule_rpc(text,jsonb) to authenticated;
commit;
