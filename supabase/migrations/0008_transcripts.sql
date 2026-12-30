-- Machine transcripts of shiurim (Yiddish/English code-switching ASR, e.g. 3Yiddish
-- Omnilingual running on a worker box). One row per shiur; the row doubles as the
-- work queue: workers claim 'pending' rows, transcribe, and write back raw_text.
-- Raw ASR output is search-grade, not publish-grade; a later cleanup pass fills
-- cleaned_text. Never overwrite raw_text.
--
-- Apply in the Supabase SQL editor (or `supabase db push`), then run the enqueue
-- statement at the bottom once to queue the backfill (newest first).

do $$ begin
  create type transcript_status as enum ('pending', 'running', 'done', 'failed');
exception when duplicate_object then null; end $$;

create table if not exists public.shiur_transcripts (
  shiur_id     bigint primary key references public.shiurim(id) on delete cascade,
  status       transcript_status not null default 'pending',
  model        text,                                -- e.g. '2026.11.18-omni'
  raw_text     text,                                -- stitched ASR output, verbatim
  cleaned_text text,                                -- LLM-cleaned; filled by a later pass
  segments     jsonb not null default '[]'::jsonb,  -- [{ "s": start sec, "e": end sec, "t": text }] per audio chunk
  priority     int not null default 0,              -- higher = claimed sooner
  attempts     int not null default 0,
  claimed_by   text,                                -- worker hostname
  claimed_at   timestamptz,
  error        text,                                -- last failure, if any
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

-- Claim order: highest priority, then newest shiur first.
create index if not exists shiur_transcripts_queue
  on public.shiur_transcripts (status, priority desc, shiur_id desc);

-- Full-text search over raw transcripts (simple config: mixed Yiddish/English/Hebrew).
create index if not exists shiur_transcripts_raw_fts
  on public.shiur_transcripts using gin (to_tsvector('simple', coalesce(raw_text, '')));

alter table public.shiur_transcripts enable row level security;
-- Public read only for finished transcripts of published shiurim (mirrors shiur_captions).
-- Writes happen with the service-role key, which bypasses RLS.
drop policy if exists "transcripts readable when done and shiur is published" on public.shiur_transcripts;
create policy "transcripts readable when done and shiur is published" on public.shiur_transcripts
  for select using (
    status = 'done'
    and exists (select 1 from public.shiurim s where s.id = shiur_id and s.status = 'published')
  );

-- ---------- enqueue backfill (run once after applying; safe to re-run) ----------
-- Queues every published audio shiur that has no transcript row yet.
-- priority = shiur id, so workers drain newest-first.
insert into public.shiur_transcripts (shiur_id, priority)
select s.id, s.id::int
from public.shiurim s
where s.status = 'published'
  and s.media_type = 'audio'
  and s.media_key is not null
on conflict (shiur_id) do nothing;
