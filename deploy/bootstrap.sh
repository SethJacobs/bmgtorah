#!/usr/bin/env bash
# Bootstrap BMGTorah (web + workers) on a fresh Ubuntu ARM64/x86 box.
# Prereqs you must supply (not in git): .env.local with Supabase + S3 keys,
# Cloudflare Tunnel token, Pi ai-gateway reachable for translation.
set -euo pipefail
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"

command -v node >/dev/null || { echo "Install Node 22 first"; exit 1; }
command -v python3 >/dev/null || { echo "Install python3 first"; exit 1; }
[ -f .env.local ] || { echo "Create .env.local from .env.example first"; exit 1; }

npm ci
npm run build

# 3Yiddish transcription CLI (Omnilingual model downloads on first run)
if ! command -v 3yiddish >/dev/null; then
  echo "Install 3yiddish: https://3yiddish.tripleu.org (see scripts/transcription-worker/README.md)"
fi

# systemd units (adjust User/paths if not ubuntu + ~/bmgtorah-app)
for unit in deploy/systemd/*.service; do
  sed "s|/home/ubuntu/bmgtorah-app|$APP_DIR|g; s|User=ubuntu|User=$USER|" "$unit" \
    | sudo tee "/etc/systemd/system/$(basename "$unit")" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now bmgtorah-web bmgtorah-translation
# Transcription unit lives with its worker for now:
echo "Start transcription per scripts/transcription-worker/README.md"
echo "Cloudflare Tunnel: sudo cloudflared service install <TOKEN>  # token from Cloudflare Zero Trust"
curl -s -o /dev/null -w "local web: %{http_code}\n" http://127.0.0.1:3000/ || true
