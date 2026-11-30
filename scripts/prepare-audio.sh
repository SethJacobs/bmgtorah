#!/usr/bin/env bash
# Converts every recording on a USB drive (or any folder) into small speech MP3s ready for
# BMGTorah's Admin → Bulk upload page. Originals are never changed.
#
# Usage (in Terminal):
#   bash ~/development/bmgtorah/scripts/prepare-audio.sh "/Volumes/USB NAME"
#
# Output goes to ~/development/bmgtorah-import/ready/<drive name>/ as 64 kbps mono MP3s
# (speech sounds the same and takes a fraction of the space). Files in sub-folders are
# named "Folder - File.mp3" so you can tell them apart. Re-running skips files already done.
set -euo pipefail

SRC="${1:-}"
if [[ -z "$SRC" || ! -d "$SRC" ]]; then
  echo "Usage: bash prepare-audio.sh \"/Volumes/YOUR USB\""; echo "Drives plugged in now:"; ls /Volumes; exit 1
fi
command -v ffmpeg >/dev/null || { echo "ffmpeg is not installed. Install it with:  brew install ffmpeg"; exit 1; }

NAME="$(basename "$SRC")"
OUT="$HOME/development/bmgtorah-import/ready/$NAME"
mkdir -p "$OUT"
LOG="$OUT/_list.csv"
[[ -f "$LOG" ]] || echo "original,converted,minutes" > "$LOG"

count=0; skipped=0; failed=0
while IFS= read -r -d '' f; do
  rel="${f#$SRC/}"
  dir="$(dirname "$rel")"; base="$(basename "${rel%.*}")"
  if [[ "$dir" == "." ]]; then name="$base"; else name="$(echo "$dir" | tr '/' ' ') - $base"; fi
  name="$(echo "$name" | tr -s ' ' | sed 's/[:\\]/-/g')"
  dest="$OUT/$name.mp3"
  if [[ -s "$dest" ]]; then skipped=$((skipped+1)); continue; fi
  printf '→ %s\n' "$rel"
  if ffmpeg -hide_banner -loglevel error -nostdin -y -i "$f" -vn -ac 1 -ar 44100 -codec:a libmp3lame -b:a 64k "$dest.part.mp3"; then
    mv "$dest.part.mp3" "$dest"
    mins=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$dest" 2>/dev/null | awk '{printf "%d", $1/60}')
    printf '"%s","%s",%s\n' "$rel" "$name.mp3" "${mins:-}" >> "$LOG"
    count=$((count+1))
  else
    rm -f "$dest.part.mp3"; echo "   ✗ could not convert"; failed=$((failed+1))
  fi
done < <(find "$SRC" -type f \( -iname '*.mp3' -o -iname '*.wav' -o -iname '*.wma' -o -iname '*.m4a' -o -iname '*.aac' \
  -o -iname '*.flac' -o -iname '*.ogg' -o -iname '*.aif' -o -iname '*.aiff' -o -iname '*.amr' -o -iname '*.3gp' \
  -o -iname '*.mp4' -o -iname '*.mov' -o -iname '*.m4v' -o -iname '*.avi' -o -iname '*.mpg' -o -iname '*.mpeg' -o -iname '*.wmv' -o -iname '*.mkv' \) \
  -not -name '._*' -print0 | sort -z)

echo
echo "Done: $count converted, $skipped already done, $failed failed."
echo "Total size: $(du -sh "$OUT" | cut -f1)   (BMGTorah's free storage is 10 GB in all)"
echo "Next: open BMGTorah → Admin → Bulk upload, pick a series, and select everything in:"
echo "  $OUT"
open "$OUT" 2>/dev/null || true
