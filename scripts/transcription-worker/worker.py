#!/usr/bin/env python3
"""BMGTorah transcription worker.

Claims pending rows from public.shiur_transcripts (Supabase REST, service-role
key), downloads the shiur MP3, splits it into <=9-minute chunks, transcribes
chunks in parallel with the local 3yiddish CLI (Omnilingual model), stitches
the text with chunk offsets, and writes raw_text + segments back.

Python 3 stdlib only. No ffmpeg needed: MP3 frames are parsed directly
(header bitrate/sample-rate per frame), so chunk boundaries land on frame
sync with exact durations even for VBR files. Estimating duration from
duration_seconds or the first frame's bitrate and byte-slicing assumed CBR
and produced >10-minute chunks on VBR files (rejected by 3yiddish), so
that path is only a fallback when frame parsing fails, with a conservative
7-minute chunk target. A chunk still rejected as too long is split in half
and retried rather than failing the whole shiur.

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


# MPEG audio frame tables: bitrates (kbps) by version group and layer,
# sample rates (Hz) by version. Version bits: 3=MPEG1, 2=MPEG2, 0=MPEG2.5.
_BITRATES = {
    (1, 1): [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    (1, 2): [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    (1, 3): [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
    (2, 1): [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    (2, 2): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    (2, 3): [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
_SAMPLE_RATES = {3: [44100, 48000, 32000], 2: [22050, 24000, 16000],
                 0: [11025, 12000, 8000]}


def parse_mp3_frames(data):
    """Parse MP3 frame headers. Returns [(byte_offset, frame_seconds), ...]
    in file order, or [] if the stream doesn't parse as MP3 frames.
    Exact for VBR: each frame's duration is samples/sample-rate."""
    pos = 0
    if data[:3] == b"ID3" and len(data) >= 10:  # skip ID3v2 tag
        tag_size = ((data[6] & 0x7F) << 21 | (data[7] & 0x7F) << 14
                    | (data[8] & 0x7F) << 7 | (data[9] & 0x7F))
        pos = 10 + tag_size + (10 if data[5] & 0x10 else 0)  # +footer flag
    frames = []
    n = len(data)
    while pos + 4 <= n:
        if data[pos] != 0xFF or (data[pos + 1] & 0xE0) != 0xE0:
            pos += 1  # resync over garbage between frames
            continue
        ver_bits = (data[pos + 1] >> 3) & 0x3
        layer_bits = (data[pos + 1] >> 1) & 0x3
        br_idx = (data[pos + 2] >> 4) & 0xF
        sr_idx = (data[pos + 2] >> 2) & 0x3
        padding = (data[pos + 2] >> 1) & 0x1
        if ver_bits == 1 or layer_bits == 0 or br_idx in (0, 15) or sr_idx == 3:
            pos += 1
            continue
        version = 1 if ver_bits == 3 else 2  # MPEG2 and 2.5 share tables
        layer = 4 - layer_bits  # bits 3,2,1 -> Layer I, II, III
        bitrate = _BITRATES[(version, layer)][br_idx] * 1000
        sample_rate = _SAMPLE_RATES[ver_bits][sr_idx]
        if layer == 1:
            frame_len = (12 * bitrate // sample_rate + padding) * 4
            samples = 384
        elif layer == 2:
            frame_len = 144 * bitrate // sample_rate + padding
            samples = 1152
        elif version == 1:
            frame_len = 144 * bitrate // sample_rate + padding
            samples = 1152
        else:
            frame_len = 72 * bitrate // sample_rate + padding
            samples = 576
        if frame_len < 4 or pos + frame_len > n:
            break  # truncated final frame / trailing tag
        frames.append((pos, samples / sample_rate))
        pos += frame_len
    return frames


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


def split_chunks(path, size, meta, out_dir):
    """Split an MP3 into <=CHUNK_SECONDS pieces on frame boundaries.
    Returns ([(start_sec, end_sec, chunk_path)], total_seconds).
    Frame-parsed durations are exact even for VBR; if parsing fails, fall
    back to byte-slicing on an estimated duration with a 7-minute target
    so estimation error can't push a chunk over the 10-minute tool limit."""
    data = path.read_bytes()
    frames = parse_mp3_frames(data)
    if len(frames) >= 10:
        duration = sum(sec for _, sec in frames)
        if duration <= CFG["CHUNK_SECONDS"]:
            return [(0.0, duration, path)], duration
        chunks = []
        start_off, start_sec = frames[0][0], 0.0
        elapsed = 0.0
        for off, sec in frames:
            if elapsed - start_sec + sec > CFG["CHUNK_SECONDS"] and off > start_off:
                cp = out_dir / f"chunk{len(chunks):03d}.mp3"
                cp.write_bytes(data[start_off:off])
                chunks.append((start_sec, elapsed, cp))
                start_off, start_sec = off, elapsed
            elapsed += sec
        cp = out_dir / f"chunk{len(chunks):03d}.mp3"
        cp.write_bytes(data[start_off:])
        chunks.append((start_sec, duration, cp))
        return chunks, duration
    # Fallback: estimated duration, conservative chunk target.
    duration = estimate_duration(path, size, meta)
    target = min(CFG["CHUNK_SECONDS"], 420)
    n = max(1, int(duration // target) + (1 if duration % target else 0))
    if n == 1:
        return [(0.0, duration, path)], duration
    bytes_per_sec = size / duration
    bounds = [0]
    for k in range(1, n):
        j = int(k * target * bytes_per_sec)
        while j < len(data) - 2 and not (data[j] == 0xFF and (data[j + 1] & 0xE0) == 0xE0):
            j += 1
        bounds.append(j)
    bounds.append(size)
    chunks = []
    for k in range(n):
        cp = out_dir / f"chunk{k:03d}.mp3"
        cp.write_bytes(data[bounds[k]:bounds[k + 1]])
        chunks.append((bounds[k] / bytes_per_sec, bounds[k + 1] / bytes_per_sec, cp))
    return chunks, duration


def transcribe_file(path):
    out = subprocess.run(
        [CFG["THREE_YIDDISH_BIN"], "transcribe", "--json",
         "--model", CFG["MODEL"], str(path)],
        capture_output=True, text=True, timeout=3600)
    if out.returncode != 0:
        raise RuntimeError(f"3yiddish failed on {path.name}: {out.stderr[-500:]}")
    return json.loads(out.stdout)["text"].strip()


def transcribe_chunk(chunk, depth=0):
    start, end, path = chunk
    try:
        text = transcribe_file(path)
    except RuntimeError as e:
        # Safety net: a chunk still over the tool's 10-minute limit (should
        # not happen with frame-accurate splitting) gets halved at a frame
        # boundary and retried instead of failing the whole shiur.
        if depth >= 3 or not ("ten minutes" in str(e) or "exceeds" in str(e)):
            raise
        data = path.read_bytes()
        frames = parse_mp3_frames(data)
        if len(frames) < 2:
            raise
        mid_off, mid_sec = frames[len(frames) // 2][0], start + (end - start) / 2
        log(f"{path.name}: rejected as too long, splitting in half (depth {depth})")
        halves = []
        for suffix, blob in (("a", data[:mid_off]), ("b", data[mid_off:])):
            hp = path.with_name(f"{path.stem}{suffix}{path.suffix}")
            hp.write_bytes(blob)
            halves.append(hp)
        left = transcribe_chunk((start, mid_sec, halves[0]), depth + 1)
        right = transcribe_chunk((mid_sec, end, halves[1]), depth + 1)
        return {"s": round(start, 1), "e": round(end, 1),
                "t": (left["t"] + " " + right["t"]).strip()}
    return {"s": round(start, 1), "e": round(end, 1), "t": text}


def process(shiur_id, meta, max_chunks=None):
    work = CFG["WORK_DIR"] / str(shiur_id)
    work.mkdir(parents=True, exist_ok=True)
    mp3 = work / "audio.mp3"
    if not mp3.exists():
        size = download_mp3(shiur_id, mp3)
        log(f"shiur {shiur_id}: downloaded {size/1e6:.1f} MB")
    size = mp3.stat().st_size
    chunks, duration = split_chunks(mp3, size, meta, work)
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
