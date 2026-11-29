-- Remembers where an imported shiur came from (e.g. a podcast episode's guid) so re-imports skip it.
alter table public.shiurim add column if not exists source_guid text;
create unique index if not exists shiurim_source_guid_key on public.shiurim (source_guid) where source_guid is not null;
