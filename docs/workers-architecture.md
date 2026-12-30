# BMGTorah distributed workers (2026-12-29)

- Web: Next.js on Oracle Always Free A1 (2 OCPU/8GB), systemd `bmgtorah-web`
  :3000, Cloudflare Tunnel `bmgtorah-oracle` -> bmgtorah.us/www.
  Media: Backblaze B2 behind media.bmgtorah.us (Cloudflare CDN).
  DB/auth: Supabase. Netlify paused (credits, reset Jan 7 2027), Vercel 402.
- Transcription worker: Oracle systemd `bmgtorah-transcription`,
  scripts/transcription-worker/ (PR #3). 3Yiddish Omnilingual, newest first,
  queue in `shiur_transcripts`. Downloads via https://bmgtorah.us (not
  localhost, so web restarts don't fail the queue).
- Translation worker: Oracle systemd `bmgtorah-translation`,
  scripts/translation-worker/. Done transcripts -> English `shiur_captions`
  via Pi ai-gateway free model. UI: player subtitles + shiur-page transcript.
- Pi ai-gateway: OpenAI-compatible router to free LLMs (separate repo,
  ~/home-server/pi-ai-gateway on the Pi; Dec 29 fixes uncommitted there).
- CPU priority: web CPUWeight=400/Nice=-5; workers CPUWeight=50/Nice=10.
  Stay on Oracle unless AI work overloads the box.
- Storage: B2 ~7.5GB/10GB free Dec 29; revisit at ~8GB (R2 overflow vs
  paying B2 pennies; AWS ruled out — 6-month credit clock).
- TODO: page caching (homepage ~2.6s public), commit Pi gateway fixes,
  transcription worker systemd unit into deploy/.

## Bootstrap on a new box
`deploy/bootstrap.sh` after cloning + creating `.env.local`.
Not in git (by design): Supabase/S3 secrets, Cloudflare Tunnel token,
3Yiddish binary+model, Pi ai-gateway. With those supplied, a fresh box
runs web + translation; transcription needs its unit (TODO in deploy/).
