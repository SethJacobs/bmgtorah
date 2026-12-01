#!/usr/bin/env bash
# English subtitles for Yiddish (or Hebrew) shiurim, made on your Mac with Whisper (free, offline).
#
#   bash scripts/subtitle.sh setup                     # once: installs whisper-cpp + ffmpeg, downloads the model (~3 GB)
#   bash scripts/subtitle.sh translate <file-or-URL> [name]
#        → ~/development/bmgtorah-import/subtitles/<name>.vtt  (upload it on the shiur's 🗨 Subtitles page)
#   bash scripts/subtitle.sh detect <list.csv>         # guess the spoken language of many recordings
#        list.csv columns: id,url[,anything else]  → writes <list>-languages.csv  (id,language,confidence)
#   bash scripts/subtitle.sh translate-list <list-languages.csv> [yi]
#        → subtitles for every row detected as Yiddish (or the language you give), named by shiur id
#
# Set MODEL=medium for a faster, slightly less accurate model.
set -euo pipefail

# On Apple Silicon (M1/M2/M3), use the native Homebrew in /opt/homebrew, not an Intel/Rosetta one in /usr/local.
if [[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" == "1" && "$(uname -m)" != "arm64" ]]; then
  exec arch -arm64 /bin/bash "$0" "$@"     # re-run this script natively instead of under Rosetta
fi
[[ -x /opt/homebrew/bin/brew ]] && export PATH="/opt/homebrew/bin:$PATH"

BASE="$HOME/development/bmgtorah-import"
MODELS="$BASE/models"
OUTDIR="$BASE/subtitles"
TMP="$BASE/.tmp-subtitles"
MODEL_NAME="${MODEL:-large-v3}"
MODEL_FILE="$MODELS/ggml-$MODEL_NAME.bin"
mkdir -p "$MODELS" "$OUTDIR" "$TMP"

whisper_bin() {
  for b in whisper-cli whisper-cpp main; do command -v "$b" >/dev/null && { echo "$b"; return; }; done
  echo ""; }

need() {
  local w; w="$(whisper_bin)"
  [[ -n "$w" ]] || { echo "Whisper isn't installed yet. Run:  bash scripts/subtitle.sh setup"; exit 1; }
  command -v ffmpeg >/dev/null || { echo "ffmpeg isn't installed. Run:  bash scripts/subtitle.sh setup"; exit 1; }
  [[ -s "$MODEL_FILE" ]] || { echo "The $MODEL_NAME model isn't downloaded. Run:  bash scripts/subtitle.sh setup"; exit 1; }
  WHISPER="$w"
}

to_wav() { # source (file or URL), output wav, [start seconds], [duration seconds]
  local args=(-hide_banner -loglevel error -nostdin -y)
  [[ -n "${3:-}" ]] && args+=(-ss "$3")
  args+=(-i "$1")
  [[ -n "${4:-}" ]] && args+=(-t "$4")
  ffmpeg "${args[@]}" -vn -ac 1 -ar 16000 -c:a pcm_s16le "$2"
}

cmd="${1:-help}"; shift || true
case "$cmd" in
  setup)
    if [[ "$(uname -m)" == "arm64" && ! -x /opt/homebrew/bin/brew ]]; then
      echo "This Mac has an Apple chip, but only the Intel version of Homebrew is installed."
      echo "Install the Apple-chip version (it lives alongside the old one), then run setup again:"
      echo '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
      exit 1
    fi
    command -v brew >/dev/null || { echo "Homebrew is needed first: https://brew.sh"; exit 1; }
    [[ -n "$(whisper_bin)" ]] || brew install whisper-cpp
    command -v ffmpeg >/dev/null || brew install ffmpeg
    if [[ ! -s "$MODEL_FILE" ]]; then
      echo "Downloading the Whisper $MODEL_NAME model (one time)…"
      curl -L --fail --progress-bar -o "$MODEL_FILE.part" "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$MODEL_NAME.bin"
      mv "$MODEL_FILE.part" "$MODEL_FILE"
    fi
    echo "Ready. Whisper: $(whisper_bin)   Model: $MODEL_FILE"
    ;;

  translate)
    need
    SRC="${1:?Give a file or URL}"
    NAME="${2:-$(basename "${SRC%%\?*}")}"; NAME="${NAME%.*}"
    WAV="$TMP/$$.wav"
    echo "Preparing audio…"; to_wav "$SRC" "$WAV"
    echo "Transcribing and translating to English (this takes a while for long shiurim)…"
    "$WHISPER" -m "$MODEL_FILE" -f "$WAV" -l "${LANG_IN:-yi}" -tr -ovtt -of "$OUTDIR/$NAME" -pp 2>&1 | grep -E "progress|error" || true
    rm -f "$WAV"
    echo "Done: $OUTDIR/$NAME.vtt"
    [[ -n "${NO_OPEN:-}" ]] || open "$OUTDIR" 2>/dev/null || true
    ;;

  detect)
    need
    LIST="${1:?Give a CSV list (id,url)}"
    OUT="${LIST%.csv}-languages.csv"
    [[ -f "$OUT" ]] || echo "id,language,confidence,url" > "$OUT"
    tail -n +2 "$LIST" | while IFS=, read -r id url _rest; do
      [[ -z "$id" ]] && continue
      grep -q "^$id," "$OUT" && continue           # already checked
      WAV="$TMP/detect-$id.wav"
      # sample 30 seconds starting a minute in (skips introductions); fall back to the start for short files
      if ! to_wav "$url" "$WAV" 60 30 2>/dev/null || [[ ! -s "$WAV" ]]; then to_wav "$url" "$WAV" 0 30 2>/dev/null || true; fi
      if [[ -s "$WAV" ]]; then
        line="$("$WHISPER" -m "$MODEL_FILE" -f "$WAV" -l auto -dl 2>&1 | grep -i "auto-detected language" | tail -1 || true)"
        lang="$(echo "$line" | sed -E 's/.*language: ([a-z]+).*/\1/')"; prob="$(echo "$line" | sed -E 's/.*p = ([0-9.]+).*/\1/')"
      else lang="error"; prob=""; fi
      echo "$id,${lang:-unknown},${prob:-},$url" >> "$OUT"
      printf '%-6s %-8s %s\n' "$id" "${lang:-?}" "${prob:-}"
      rm -f "$WAV"
    done
    echo "Results: $OUT"
    ;;

  translate-list)
    need
    LIST="${1:?Give the -languages.csv from detect}"; WANT="${2:-yi}"
    tail -n +2 "$LIST" | while IFS=, read -r id lang _prob url; do
      [[ "$lang" == "$WANT" ]] || continue
      [[ -s "$OUTDIR/shiur-$id.vtt" ]] && { echo "skip $id (done)"; continue; }
      echo "== shiur $id =="
      NO_OPEN=1 LANG_IN="$WANT" bash "$0" translate "$url" "shiur-$id" || echo "   ✗ failed"
    done
    ;;

  *) sed -n '2,15p' "$0" ;;
esac
