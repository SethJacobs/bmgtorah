/** One subtitle line: start/end in seconds and its text. */
export type Cue = { s: number; e: number; t: string };

const toSec = (ts: string) => {
  const p = ts.trim().replace(",", ".").split(":").map(Number);
  return p.reduce((a, n) => a * 60 + n, 0);
};

/** Parses WebVTT or SRT text into cues. */
export function parseSubtitles(text: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = text.replace(/\r/g, "").split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split("\n").filter(Boolean);
    const i = lines.findIndex((l) => l.includes("-->"));
    if (i < 0) continue;
    const [a, z] = lines[i].split("-->");
    const t = lines.slice(i + 1).join(" ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (!t) continue;
    cues.push({ s: Math.round(toSec(a) * 100) / 100, e: Math.round(toSec(z.split(" ").filter(Boolean)[0]) * 100) / 100, t });
  }
  return cues.sort((x, y) => x.s - y.s);
}

const pad = (n: number, w = 2) => String(Math.floor(n)).padStart(w, "0");
function vttTime(sec: number) {
  const h = sec / 3600, m = (sec % 3600) / 60, s = sec % 60;
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad((sec % 1) * 1000, 3)}`;
}

/** Turns cues back into a WebVTT file. */
export function toVtt(cues: Cue[]) {
  return "WEBVTT\n\n" + cues.map((c) => `${vttTime(c.s)} --> ${vttTime(c.e)}\n${c.t}`).join("\n\n") + "\n";
}

/** The cue showing at time t (binary search), or null. */
export function cueAt(cues: Cue[], t: number): number {
  let lo = 0, hi = cues.length - 1, found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].s <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 && t <= cues[found].e + 1.5 ? found : -1;
}
