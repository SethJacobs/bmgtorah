# Transcription worker

Transcribes shiurim with the local [3Yiddish](https://3yiddish.tripleu.org) CLI
(Omnilingual model, Yiddish/English code-switching) and stores raw transcripts
in `public.shiur_transcripts` (migration `0008_transcripts.sql`), which doubles
as the work queue. Newest shiurim first (`priority = shiur_id`).

Benchmarks (2026-12-29): 9 min audio = 13m36s on the Oracle A1 box
(2 OCPU, single-threaded per chunk), 204s on an M1 Mac. A 45-min shiur is
~34 min on Oracle with 2 chunks in parallel; resizing to 4 OCPU and
`PARALLEL_CHUNKS=4` brings it to ~17 min. The tool rejects audio over
10 minutes, so the worker byte-slices CBR MP3s into <=9-min chunks
(no ffmpeg needed) and stitches with chunk offsets in `segments`.

Raw output is search-grade (garbled English characters, no punctuation
guarantees), not publish-grade. A later cleanup pass fills `cleaned_text`.

## Setup (Oracle box)

1. Apply `supabase/migrations/0008_transcripts.sql` in the Supabase SQL
   editor (includes the one-time backfill enqueue, newest first).
2. Install 3yiddish + model (already done on the Oracle box 2026-12-29):
   inspect then run the installer from 3yiddish.tripleu.org, then
   `3yiddish model pull 2026.11.18-omni`.
3. Copy this directory to `~/bmgtorah-transcription/` on the box.
4. Create `~/.config/bmgtorah-transcription/worker.env` from
   `worker.env.example` (Supabase URL + service-role key), `chmod 600`.
5. Dry-run one shiur first (no Supabase writes):
   `python3 worker.py --dry-run --shiur-id 1887 --max-chunks 1`
6. Install the service (not enabled until you say so):
   ```
   sudo cp bmgtorah-transcription.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now bmgtorah-transcription
   journalctl -u bmgtorah-transcription -f
   ```

## Notes

- Claims are conditional PATCHes (`status=eq.pending`), so a second worker
  (e.g. the Mac) can pull from the same queue safely.
- Rows stuck `running` >3h are reclaimed to `pending`; failures retry up to
  `MAX_ATTEMPTS` (default 3), then stay `failed` with the error recorded.
- To queue a single new shiur later:
  `insert into shiur_transcripts (shiur_id, priority) values (<id>, <id>) on conflict do nothing;`
- License: 3Yiddish models are noncommercial (CC BY-NC). Fine while the site
  is noncommercial; revisit before sponsors/ads.
