alter table mesy_private.signature_events add column event_id uuid default gen_random_uuid() primary key;
