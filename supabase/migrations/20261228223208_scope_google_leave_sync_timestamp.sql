create or replace function mesy_private.sync_google_leave(a date,b date,observed timestamptz,entries jsonb)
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
  update mesy_private.schedule_settings set google_read_at=observed where singleton=true;
  return true;
end;
$$;
