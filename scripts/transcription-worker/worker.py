#!/usr/bin/env python3
"""BMGTorah transcription worker.

Claims pending rows from public.shiur_transcripts (Supabase REST, service-role
key), downloads the shiur MP3, splits it into <=9-minute chunks, transcribes
chunks in parallel with the local 3yiddish CLI (Omnilingual model), stitches
the text with chunk offsets, and writes raw_text + segments back.

Python 3 stdlib only. No ffmpeg needed: MP3s here are constant-bitrate, so
chunks are byte-slices aligned to MP3 frame sync; duration comes from
file_size_bytes/duration_seconds when known, else estimated from bitrate.

Config via environment (see worker.env.example):
  SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   (required unless --dry-run)
  SITE_URL            default https://bmgtorah.us
  THREE_YIDDISH_BIN   default ~/.local/bin/3yiddish
  MODEL               default 2026.11.18-omni
  PARALLEL_CHUNKS     default 2 (match OCPU count)
  CHUNK_SECONDS       default 540 (tool rejects audio over 10 minutes)
  MAX_ATTEMPTS        default 3
  WORK_DIR            default ~/transcription-work
  POLL_SECONDS        default 60 (idle sleep between queue checks)
  STALE_MINUTES       default 180 (reclaim 'running' rows older than this)

Usage:
  worker.py                 # loop forever (systemd)
  worker.py --once          # claim and process a single shiur, then exit
  worker.py --dry-run --shiur-id 1887 [--max-chunks 1]
                            # no Supabase: download + transcribe, print result
"""
import argparse
import concurrent.futures
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

CFG = {
    "SUPABASE_URL": os.environ.get("SUPABASE_URL", "").rstrip("/"),
    "SUPABASE_SERVICE_ROLE_KEY": os.environ.get("SUPABASE_SERVICE_ROLE_KEY", ""),
    "SITE_URL": os.environ.get("SITE_URL", "https://bmgtorah.us").rstrip("/"),
    "THREE_YIDDISH_BIN": os.path.expanduser(
        os.environ.get("THREE_YIDDISH_BIN", "~/.local/bin/3yiddish")),
    "MODEL": os.environ.get("MODEL", "2026.11.18-omni"),
    "PARALLEL_CHUNKS": int(os.environ.get("PARALLEL_CHUNKS", "2")),
    "CHUNK_SECONDS": int(os.environ.get("CHUNK_SECONDS", "540")),
    "MAX_ATTEMPTS": int(os.environ.get("MAX_ATTEMPTS", "3")),
    "WORK_DIR": Path(os.path.expanduser(
        os.environ.get("WORK_DIR", "~/transcription-work"))),
    "POLL_SECONDS": int(os.environ.get("POLL_SECONDS", "60")),
    "STALE_MINUTES": int(os.environ.get("STALE_MINUTES", "180")),
}
WORKER_ID = socket.gethostname()


def log(msg):
    print(f"[{time.strftime('%Y-%m-%d %H:%M:%S')}] {msg}", flush=True)


# ---------- Supabase REST ----------
def sb(method, path, body=None, params=""):
    url = f"{CFG['SUPABASE_URL']}/rest/v1/{path}{params}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "apikey": CFG["SUPABASE_SERVICE_ROLE_KEY"],
        "Authorization": f"Bearer {CFG['SUPABASE_SERVICE_ROLE_KEY']}",
        "Content-Type": "application/json",
        "Prefer": "return=representation",
    })
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read()
        return json.loads(raw) if raw else []


def reclaim_stale():
    """Reset rows stuck in 'running' (worker died mid-job) back to pending."""
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%SZ",
                           time.gmtime(time.time() - CFG["STALE_MINUTES"] * 60))
    rows = sb("PATCH", "shiur_transcripts",
              {"status": "pending", "claimed_by": None, "claimed_at": None,
               "error": "reclaimed: stale running claim"},
              f"?status=eq.running&claimed_at=lt.{cutoff}")
    if rows:
        log(f"reclaimed {len(rows)} stale running row(s)")


def claim_next():
    """Claim the highest-priority pending row. The PATCH is conditional on
    status still being 'pending', so two workers can't claim the same row."""
    cand = sb("GET", "shiur_transcripts", None,
              "?status=eq.pending&attempts=lt.%d"
              "&order=priority.desc,shiur_id.desc&limit=1"
              "&select=shiur_id,attempts" % CFG["MAX_ATTEMPTS"])
    if not cand:
        return None
    shiur_id = cand[0]["shiur_id"]
    claimed = sb("PATCH", "shiur_transcripts",
                 {"status": "running", "claimed_by": WORKER_ID,
                  "claimed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                  "attempts": cand[0]["attempts"] + 1, "model": CFG["MODEL"],
                  "error": None},
                 f"?shiur_id=eq.{shiur_id}&status=eq.pending")
    return claimed[0] if claimed else None  # None = another worker won; retry


def finish(shiur_id, ok, raw_text=None, segments=None, error=None):
    body = {"status": "done" if ok else "failed",
            "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "error": error}
    if ok:
        body.update({"raw_text": raw_text, "segments": segments})
    sb("PATCH", "shiur_transcripts", body, f"?shiur_id=eq.{shiur_id}")


def shiur_meta(shiur_id):
    rows = sb("GET", "shiurim", None,
              f"?id=eq.{shiur_id}&select=id,title,duration_seconds,file_size_bytes")
    return rows[0] if rows else {"id": shiur_id}


# ---------- audio ----------
def download_mp3(shiur_id, dest):
    url = f"{CFG['SITE_URL']}/api/download/{shiur_id}"
    req = urllib.request.Request(url, headers={"User-Agent": "bmgtorah-transcription-worker"})
    with urllib.request.urlopen(req, timeout=300) as resp, open(dest, "wb") as f:
        while True:
            block = resp.read(1 << 20)
            if not block:
                break
            f.write(block)
    return dest.stat().st_size


def estimate_duration(path, size, meta):
    if meta.get("duration_seconds"):
        return float(meta["duration_seconds"])
    # CBR estimate from first frame header bitrate.
    data = path.read_bytes()[:65536]
    bitrates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    for i in range(len(data) - 4):
        if data[i] == 0xFF and (data[i + 1] & 0xE0) == 0xE0:
            br = bitrates[(data[i + 2] >> 4) & 0xF]
            if br:
                return size * 8 / (br * 1000)
    return size * 8 / 64000  # assume 64 kbps


def split_chunks(path, size, duration, out_dir):
    """Byte-slice a CBR MP3 into <=CHUNK_SECONDS pieces, each starting at a
    frame-sync boundary. Returns [(start_sec, end_sec, chunk_path)]."""
    n = max(1, int(duration // CFG["CHUNK_SECONDS"]) + (1 if duration % CFG["CHUNK_SECONDS"] else 0))
    if n == 1:
        return [(0.0, duration, path)]
    data = path.read_bytes()
    bytes_per_sec = size / duration
    bounds = [0]
    for k in range(1, n):
        target = int(k * CFG["CHUNK_SECONDS"] * bytes_per_sec)
        j = target
        while j < len(data) - 2 and not (data[j] == 0xFF and (data[j + 1] & 0xE0) == 0xE0):
            j += 1
        bounds.append(j)
    bounds.append(size)
    chunks = []
    for k in range(n):
        cp = out_dir / f"chunk{k:03d}.mp3"
        cp.write_bytes(data[bounds[k]:bounds[k + 1]])
        chunks.append((bounds[k] / bytes_per_sec, bounds[k + 1] / bytes_per_sec, cp))
    return chunks


def transcribe_chunk(chunk):
    start, end, path = chunk
    out = subprocess.run(
        [CFG["THREE_YIDDISH_BIN"], "transcribe", "--json",
         "--model", CFG["MODEL"], str(path)],
        capture_output=True, text=True, timeout=3600)
    if out.returncode != 0:
        raise RuntimeError(f"3yiddish failed on {path.name}: {out.stderr[-500:]}")
    result = json.loads(out.stdout)
    return {"s": round(start, 1), "e": round(end, 1), "t": result["text"].strip()}


def process(shiur_id, meta, max_chunks=None):
    work = CFG["WORK_DIR"] / str(shiur_id)
    work.mkdir(parents=True, exist_ok=True)
    mp3 = work / "audio.mp3"
    if not mp3.exists():
        size = download_mp3(shiur_id, mp3)
        log(f"shiur {shiur_id}: downloaded {size/1e6:.1f} MB")
    size = mp3.stat().st_size
    duration = estimate_duration(mp3, size, meta)
    chunks = split_chunks(mp3, size, duration, work)
    if max_chunks:
        chunks = chunks[:max_chunks]
    log(f"shiur {shiur_id}: {duration/60:.1f} min, {len(chunks)} chunk(s), "
        f"{CFG['PARALLEL_CHUNKS']} parallel")
    with concurrent.futures.ThreadPoolExecutor(CFG["PARALLEL_CHUNKS"]) as pool:
        segments = list(pool.map(transcribe_chunk, chunks))
    segments.sort(key=lambda s: s["s"])
    raw = "\n".join(s["t"] for s in segments if s["t"])
    return raw, segments


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true", help="process one shiur then exit")
    ap.add_argument("--dry-run", action="store_true",
                    help="no Supabase; requires --shiur-id; prints result")
    ap.add_argument("--shiur-id", type=int)
    ap.add_argument("--max-chunks", type=int)
    args = ap.parse_args()
    CFG["WORK_DIR"].mkdir(parents=True, exist_ok=True)

    if args.dry_run:
        if not args.shiur_id:
            sys.exit("--dry-run requires --shiur-id")
        raw, segments = process(args.shiur_id, {"id": args.shiur_id}, args.max_chunks)
        print(json.dumps({"shiur_id": args.shiur_id, "model": CFG["MODEL"],
                          "words": len(raw.split()), "segments": segments,
                          "raw_text_preview": raw[:600]}, ensure_ascii=False, indent=2))
        return

    if not CFG["SUPABASE_URL"] or not CFG["SUPABASE_SERVICE_ROLE_KEY"]:
        sys.exit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (see worker.env.example)")

    log(f"worker {WORKER_ID} starting, model {CFG['MODEL']}")
    while True:
        try:
            reclaim_stale()
            row = claim_next()
        except Exception as e:  # network/Supabase hiccup: wait and retry
            log(f"queue error: {e}; sleeping {CFG['POLL_SECONDS']}s")
            if args.once:
                raise
            time.sleep(CFG["POLL_SECONDS"])
            continue
        if row is None:
            if args.once:
                log("queue empty")
                return
            time.sleep(CFG["POLL_SECONDS"])
            continue
        shiur_id = row["shiur_id"]
        try:
            raw, segments = process(shiur_id, shiur_meta(shiur_id))
            finish(shiur_id, True, raw, segments)
            log(f"shiur {shiur_id}: done, {len(raw.split())} words")
        except Exception as e:
            log(f"shiur {shiur_id}: FAILED: {e}")
            try:
                # Back to pending for retry until MAX_ATTEMPTS, then failed.
                retry = row["attempts"] + 1 < CFG["MAX_ATTEMPTS"]
                sb("PATCH", "shiur_transcripts",
                   {"status": "pending" if retry else "failed",
                    "claimed_by": None, "claimed_at": None, "error": str(e)[:1000]},
                   f"?shiur_id=eq.{shiur_id}")
            except Exception as e2:
                log(f"shiur {shiur_id}: could not record failure: {e2}")
        if args.once:
            return


if __name__ == "__main__":
    main()
