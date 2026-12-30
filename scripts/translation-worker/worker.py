#!/usr/bin/env python3
"""Translate done shiur_transcripts into English shiur_captions via Pi ai-gateway."""
import json, os, re, sys, time, urllib.request

SUPABASE = os.environ["NEXT_PUBLIC_SUPABASE_URL"].rstrip("/")
KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
GATEWAY = os.environ.get("AI_GATEWAY_URL", "http://raspberrypi.tail2ca5d.ts.net:8080").rstrip("/")
MODEL = os.environ.get("TRANSLATION_MODEL", "nvidia/nemotron-3.5-super-vl:free")

def log(*a): print(time.strftime("[%Y-%m-%d %H:%M:%S]"), *a, flush=True)

def sb(method, path, body=None):
    req = urllib.request.Request(f"{SUPABASE}/rest/v1/{path}",
        data=json.dumps(body).encode() if body is not None else None, method=method,
        headers={"apikey": KEY, "Authorization": f"Bearer {KEY}",
                 "Content-Type": "application/json", "Prefer": "return=representation,resolution=merge-duplicates"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)

def translate_chunk(text, start, end):
    prompt = (
        "Automatic transcript of a Torah shiur, in English and/or Yiddish, with garbled "
        "phonetic mixed Hebrew/Latin spelling (e.g. וויf=wife, פרieנd=friend). Reconstruct "
        "what was said as clean English subtitles. Keep Torah terms (Hashem, mitzvah, "
        "Shabbos, etc.) as-is. Lines of about 5-8 seconds, timing proportional to position, "
        f"covering {start:.0f} to {end:.0f} seconds. Return ONLY a JSON array "
        '[{"s":0,"e":6,"t":"..."}]. Give your best reconstruction; no [inaudible] lines. '
        f"Transcript: {text}")
    body = {"model": MODEL, "messages": [{"role": "user", "content": prompt}],
            "max_tokens": 16000, "reasoning": {"effort": "low", "exclude": True}}
    req = urllib.request.Request(f"{GATEWAY}/v1/chat/completions",
        data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=600) as r:
        resp = json.load(r)
    content = resp["choices"][0]["message"].get("content") or ""
    m = re.search(r"\[.*\]", content, re.S)
    if not m: raise ValueError(f"no JSON in reply: {content[:200]}")
    cues = json.loads(m.group(0))
    out = []
    for c in cues:
        t = str(c.get("t", "")).strip()
        if not t or t.lower() == "[inaudible]": continue
        s, e = float(c["s"]), float(c["e"])
        s = max(start, min(s, end)); e = max(s + 0.5, min(e, end))
        out.append({"s": round(s, 1), "e": round(e, 1), "t": t})
    if not out: raise ValueError("no usable cues")
    return out

def chunks(seg, max_chars=1400):
    text, s, e = seg["t"], float(seg["s"]), float(seg["e"])
    if len(text) <= max_chars:
        yield text, s, e; return
    words = text.split(); n = (len(text) + max_chars - 1) // max_chars
    per = (len(words) + n - 1) // n
    for i in range(n):
        part = " ".join(words[i*per:(i+1)*per])
        if part: yield part, s + (e-s)*i/n, s + (e-s)*(i+1)/n

def process(row):
    cues = []
    for seg in row["segments"] or []:
        for text, s, e in chunks(seg):
            cues += translate_chunk(text, s, e)
    cues.sort(key=lambda c: c["s"])
    sb("POST", "shiur_captions", {"shiur_id": row["shiur_id"], "lang": "en",
        "source_lang": "yi", "cues": cues, "auto": True})
    log(f"shiur {row['shiur_id']}: {len(cues)} cues published")

def main():
    log("translation worker starting, model", MODEL)
    fails = {}
    while True:
        try:
            done = sb("GET", "shiur_transcripts?select=shiur_id,segments&status=eq.done&order=shiur_id.desc&limit=50")
            have = {r["shiur_id"] for r in sb("GET", "shiur_captions?select=shiur_id&limit=1000")}
            todo = [r for r in done if r["shiur_id"] not in have and fails.get(r["shiur_id"], 0) < 3]
            if not todo:
                fails.clear()  # quota may recover; retry skipped shiurim next pass
                time.sleep(300); continue
            row = todo[0]
            try:
                process(row); fails.pop(row["shiur_id"], None)
            except Exception as ex:
                fails[row["shiur_id"]] = fails.get(row["shiur_id"], 0) + 1
                log(f"shiur {row['shiur_id']}: FAILED ({fails[row['shiur_id']]}): {ex}")
                time.sleep(60)
        except Exception as ex:
            log("loop error:", ex); time.sleep(120)

if __name__ == "__main__":
    main()
