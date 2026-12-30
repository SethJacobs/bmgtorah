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
- Storage: B2 ~9.5GB/10GB free Dec 30, 2026 (past 8GB trigger; R2 needs a
  card, ruled out). New uploads -> Oracle Object Storage Always Free bucket
  `bmgtorah-media-overflow` (20GB, us-chicago-1, namespace axntb0i9end1),
  keys prefixed `oci/` in DB = backend marker (no schema change).
  Playback: mediaUrl() routes oci/ keys to media2.bmgtorah.us (Cloudflare
  Cloud Connector oci_storage -> compat endpoint + transform prepends
  /bmgtorah-media-overflow + 1-month cache rule); legacy keys stay B2 via
  media.bmgtorah.us. Uploads use OCI_S3_* env; no silent B2 fallback.
  Total free ~30GB. Revisit at ~25GB or if Oracle changes free terms.
- TODO: page caching (homepage ~2.6s public), commit Pi gateway fixes,
  transcription worker systemd unit into deploy/.

## Bootstrap on a new box
`deploy/bootstrap.sh` after cloning + creating `.env.local`.
Not in git (by design): Supabase/S3 secrets, Cloudflare Tunnel token,
3Yiddish binary+model, Pi ai-gateway. With those supplied, a fresh box
runs web + translation; transcription needs its unit (TODO in deploy/).
