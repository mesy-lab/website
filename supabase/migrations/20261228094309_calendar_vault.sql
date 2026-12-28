-- Only the Edge Function uses this named secret. The invoker must also have
-- direct Vault privileges. Never grant either of these to portal users.
create function public.lab_calendar_config() returns jsonb
language plpgsql stable security invoker set search_path='' as $$
begin
  return (select decrypted_secret::jsonb from vault.decrypted_secrets where name='mesy_calendar_v1');
end;
$$;
revoke all on function public.lab_calendar_config() from public,anon,authenticated;
grant execute on function public.lab_calendar_config() to service_role;
