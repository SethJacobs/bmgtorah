-- English subtitles/transcripts for shiurim (mainly machine-translated Yiddish).
create table if not exists public.shiur_captions (
  shiur_id    bigint primary key references public.shiurim(id) on delete cascade,
  lang        text not null default 'en',          -- language of the caption text
  source_lang text,                                -- language spoken in the recording
  cues        jsonb not null default '[]'::jsonb,  -- [{ "s": start sec, "e": end sec, "t": text }]
  auto        boolean not null default true,       -- machine-made (not yet reviewed by a person)
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);
alter table public.shiur_captions enable row level security;
drop policy if exists "captions readable when shiur is published" on public.shiur_captions;
create policy "captions readable when shiur is published" on public.shiur_captions
  for select using (exists (select 1 from public.shiurim s where s.id = shiur_id and s.status = 'published'));
