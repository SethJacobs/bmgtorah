# Translation worker

Translates finished `shiur_transcripts` into English `shiur_captions` for the
existing player/transcript UI. Runs on the Oracle box as systemd service
`bmgtorah-translation`, calling the Pi ai-gateway free model
(`nvidia/nemotron-3.5-super-vl:free`, max_tokens 16000, reasoning low).
Newest shiurim first; retries a shiur up to 3 times per process run.

Env: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (from app
`.env.local`), optional `AI_GATEWAY_URL`, `TRANSLATION_MODEL`.
