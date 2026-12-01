"use client";
import { useState } from "react";
import { parseSubtitles, toVtt, type Cue } from "@/lib/captions";
import { clock } from "@/lib/format";
import { saveCaptions } from "../actions";

type Lang = "en" | "he" | "yi";

export default function CaptionEditor({ shiurId, initialCues, initialSourceLang, initialAuto, shiurLanguage }: {
  shiurId: number; initialCues: Cue[]; initialSourceLang: Lang; initialAuto: boolean; shiurLanguage: string;
}) {
  const [cues, setCues] = useState<Cue[]>(initialCues);
  const [sourceLang, setSourceLang] = useState<Lang>(initialSourceLang);
  const [auto, setAuto] = useState(initialAuto);
  const [setLang, setSetLang] = useState(shiurLanguage !== initialSourceLang);
  const [msg, setMsg] = useState("");
  const [saving, setSaving] = useState(false);
  const [filter, setFilter] = useState("");

  async function onFile(f: File | undefined) {
    if (!f) return;
    const parsed = parseSubtitles(await f.text());
    if (!parsed.length) { setMsg("No subtitle lines found in that file."); return; }
    setCues(parsed); setAuto(true); setMsg(`Loaded ${parsed.length} lines from ${f.name} — review, then Save.`);
  }

  async function save() {
    setSaving(true); setMsg("");
    const r = await saveCaptions({ shiurId, cues, sourceLang, auto, setShiurLanguage: setLang });
    setSaving(false);
    setMsg(r.ok ? (r.count ? `Saved ${r.count} lines.` : "Subtitles removed.") : `Error: ${r.error}`);
  }

  function download() {
    const url = URL.createObjectURL(new Blob([toVtt(cues)], { type: "text/vtt" }));
    const a = document.createElement("a"); a.href = url; a.download = `shiur-${shiurId}.vtt`; a.click(); URL.revokeObjectURL(url);
  }

  const shown = cues.map((c, i) => ({ c, i })).filter(({ c }) => !filter || c.t.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div>
      <p style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        <label className="btn">Upload .vtt / .srt
          <input type="file" accept=".vtt,.srt,text/vtt" style={{ display: "none" }} onChange={(e) => onFile(e.target.files?.[0])} />
        </label>
        <label>Spoken language{" "}
          <select value={sourceLang} onChange={(e) => setSourceLang(e.target.value as Lang)}>
            <option value="yi">Yiddish</option><option value="he">Hebrew</option><option value="en">English</option>
          </select>
        </label>
        <label><input type="checkbox" checked={setLang} onChange={(e) => setSetLang(e.target.checked)} /> Also mark the shiur as this language</label>
        <label><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Automatic (not yet reviewed)</label>
      </p>
      <p style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button className="btn primary" onClick={save} disabled={saving}>{saving ? "Saving…" : `Save ${cues.length} lines`}</button>
        {cues.length > 0 && <button className="btn" onClick={download}>Download .vtt</button>}
        {cues.length > 0 && <button className="btn" onClick={() => { if (confirm("Remove all subtitle lines? (Takes effect when you Save.)")) setCues([]); }}>Clear</button>}
        <input placeholder="Find a word…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {msg && <span className="small">{msg}</span>}
      </p>
      {cues.length === 0 ? <p className="muted">No subtitles yet.</p> : (
        <div style={{ maxHeight: 600, overflowY: "auto", border: "1px solid var(--border, #e2e6ee)", borderRadius: 8 }}>
          {shown.slice(0, 1500).map(({ c, i }) => (
            <div key={i} style={{ display: "grid", gridTemplateColumns: "5.5em 1fr", gap: 8, padding: "4px 8px", borderTop: i ? "1px solid #f0f2f6" : undefined }}>
              <span className="small muted" style={{ paddingTop: 6, fontVariantNumeric: "tabular-nums" }}>{clock(c.s)}</span>
              <textarea rows={1} value={c.t} dir="ltr" style={{ width: "100%", resize: "vertical" }}
                onChange={(e) => setCues((prev) => prev.map((x, j) => (j === i ? { ...x, t: e.target.value } : x)))} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
