"use client";
import { useMemo, useRef, useState } from "react";

type Opt = { id: number; label: string };
type Item = {
  guid: string; title: string; pubDate: string | null; duration: number | null;
  url: string; type: string; length: number | null; description: string; imported: boolean;
};
type Row = Item & { state?: "queued" | "working" | "done" | "skipped" | "error"; note?: string; id?: number };

// Free tier is 10 GB; stop well short of it
const STORAGE_LIMIT = 9.5 * 1024 ** 3;
const gb = (n: number) => (n / 1024 ** 3).toFixed(2) + " GB";
const mins = (s: number | null) => (s ? `${Math.round(s / 60)} min` : "—");

export default function PodcastImport({ speakers, series, categories, venues }: {
  speakers: Opt[]; series: (Opt & { speakerId: number | null })[]; categories: Opt[]; venues: Opt[];
}) {
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [feedTitle, setFeedTitle] = useState("");
  const [usedBytes, setUsedBytes] = useState(0);
  const [rows, setRows] = useState<Row[]>([]);

  const [speakerId, setSpeakerId] = useState(speakers[0]?.id ?? 0);
  const [seriesId, setSeriesId] = useState(0);
  const [categoryId, setCategoryId] = useState(0);
  const [venueId, setVenueId] = useState(0);
  const [language, setLanguage] = useState<"en" | "he" | "yi">("en");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit, setLimit] = useState(50);
  const [order, setOrder] = useState<"newest" | "oldest">("newest");

  const [running, setRunning] = useState(false);
  const stopRef = useRef(false);

  async function loadFeed() {
    setLoading(true); setError(""); setRows([]);
    try {
      const res = await fetch("/api/admin/podcast/preview", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Could not read feed");
      setFeedTitle(data.author ? `${data.title} — ${data.author}` : data.title);
      setUsedBytes(data.usedBytes);
      setRows(data.items);
    } catch (e) { setError((e as Error).message); }
    setLoading(false);
  }

  const matching = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = rows.filter((r) => !r.imported && r.state !== "done" && r.state !== "skipped"
      && (!needle || r.title.toLowerCase().includes(needle))
      && (!from || (r.pubDate ?? "") >= from) && (!to || (r.pubDate ?? "") <= to));
    list.sort((a, b) => (a.pubDate ?? "").localeCompare(b.pubDate ?? "") * (order === "newest" ? -1 : 1));
    return list;
  }, [rows, q, from, to, order]);

  const batch = matching.slice(0, Math.max(0, limit));
  // Feeds sometimes omit sizes; estimate ~1 MB/min for those
  const [shrink, setShrink] = useState(true);
  const est = (r: Item) => {
    const orig = r.length ?? (r.duration ? r.duration * 16000 : 15 * 1024 ** 2);
    return shrink && r.duration ? Math.min(orig, r.duration * 8000) : orig;
  };
  const batchBytes = batch.reduce((n, r) => n + est(r), 0);
  const allBytes = rows.filter((r) => !r.imported).reduce((n, r) => n + est(r), 0);
  const importedCount = rows.filter((r) => r.imported || r.state === "done" || r.state === "skipped").length;
  const overBudget = usedBytes + batchBytes > STORAGE_LIMIT;

  const update = (guid: string, patch: Partial<Row>) => setRows((p) => p.map((r) => (r.guid === guid ? { ...r, ...patch } : r)));

  async function run() {
    if (!speakerId) { setError("Choose a speaker"); return; }
    setRunning(true); stopRef.current = false; setError("");
    const queue = batch.map((r) => r.guid);
    queue.forEach((g) => update(g, { state: "queued", note: undefined }));
    let used = usedBytes;
    for (const guid of queue) {
      if (stopRef.current) { update(guid, { state: undefined }); continue; }
      const item = rows.find((r) => r.guid === guid)!;
      if (used + est(item) > STORAGE_LIMIT) { update(guid, { state: "error", note: "Stopped: storage limit reached" }); stopRef.current = true; continue; }
      update(guid, { state: "working" });
      try {
        const res = await fetch("/api/admin/podcast/import", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ item, speakerId, seriesId: seriesId || null, categoryId: categoryId || null, venueId: venueId || null, language, shrink }),
        });
        const data = await res.json().catch(() => ({ error: `Server error ${res.status}` }));
        if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
        used += data.bytes || 0;
        setUsedBytes(used);
        update(guid, { state: data.skipped ? "skipped" : "done", id: data.id, imported: true,
          note: data.skipped ? "Already on the site" : data.shrunk ? `${(data.originalBytes / 1048576).toFixed(1)} → ${(data.bytes / 1048576).toFixed(1)} MB` : undefined });
      } catch (e) {
        update(guid, { state: "error", note: (e as Error).message });
      }
    }
    setRunning(false);
  }

  const seriesForSpeaker = series.filter((s) => !s.speakerId || s.speakerId === speakerId);
  const shown = rows.filter((r) => r.state).concat(matching.filter((r) => !r.state)).slice(0, 300);

  return (
    <div>
      <p style={{ display: "flex", gap: 8 }}>
        <input type="url" placeholder="https://…/rss" value={url} onChange={(e) => setUrl(e.target.value)} style={{ flex: 1 }} disabled={running} />
        <button className="btn primary" onClick={loadFeed} disabled={loading || running || !url}>{loading ? "Reading…" : "Load feed"}</button>
      </p>
      {error && <p style={{ color: "#b00" }}>{error}</p>}

      {rows.length > 0 && (
        <>
          <h3>{feedTitle}</h3>
          <p className="small">
            {rows.length} episodes · {importedCount} already on BMGTorah · the rest ≈ {gb(allBytes)}{shrink ? " after shrinking" : ""}<br />
            Storage in use: <strong>{gb(usedBytes)}</strong> of 10 GB free
          </p>

          <fieldset style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 8, border: "1px solid var(--border, #ddd)", padding: 12 }}>
            <legend>File them under</legend>
            <label>Speaker *<br />
              <select value={speakerId} onChange={(e) => { setSpeakerId(Number(e.target.value)); setSeriesId(0); }} disabled={running}>
                {speakers.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select></label>
            <label>Series<br />
              <select value={seriesId} onChange={(e) => setSeriesId(Number(e.target.value))} disabled={running}>
                <option value={0}>— None —</option>
                {seriesForSpeaker.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
              </select></label>
            <label>Topic<br />
              <select value={categoryId} onChange={(e) => setCategoryId(Number(e.target.value))} disabled={running}>
                <option value={0}>— None —</option>
                {categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
              </select></label>
            <label>Location<br />
              <select value={venueId} onChange={(e) => setVenueId(Number(e.target.value))} disabled={running}>
                <option value={0}>— None —</option>
                {venues.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select></label>
            <label>Language<br />
              <select value={language} onChange={(e) => setLanguage(e.target.value as "en" | "he" | "yi")} disabled={running}>
                <option value="en">English</option><option value="he">עברית</option><option value="yi">אידיש</option>
              </select></label>
          </fieldset>

          <fieldset style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, border: "1px solid var(--border, #ddd)", padding: 12, marginTop: 8 }}>
            <legend>Which episodes</legend>
            <label>Title contains<br /><input value={q} onChange={(e) => setQ(e.target.value)} disabled={running} /></label>
            <label>From date<br /><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} disabled={running} /></label>
            <label>To date<br /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} disabled={running} /></label>
            <label>Start with<br />
              <select value={order} onChange={(e) => setOrder(e.target.value as "newest" | "oldest")} disabled={running}>
                <option value="newest">Newest</option><option value="oldest">Oldest</option>
              </select></label>
            <label title="Speech sounds the same at 64 kbps mono and takes far less space">
              <input type="checkbox" checked={shrink} onChange={(e) => setShrink(e.target.checked)} disabled={running} /> Shrink to 64 kbps mono (recommended)
            </label>
            <label>How many<br /><input type="number" min={1} value={limit} onChange={(e) => setLimit(Number(e.target.value))} disabled={running} /></label>
          </fieldset>

          <p style={{ marginTop: 12 }}>
            {!running ? (
              <button className="btn primary" onClick={run} disabled={!batch.length || overBudget}>
                Import {batch.length} episode{batch.length === 1 ? "" : "s"} (≈ {gb(batchBytes)})
              </button>
            ) : (
              <button className="btn" onClick={() => { stopRef.current = true; }}>Stop after current episode</button>
            )}{" "}
            <span className="small muted">{matching.length} match the filters</span>
          </p>
          {overBudget && <p style={{ color: "#b00" }}>That would go past the free storage limit ({gb(usedBytes)} used + {gb(batchBytes)}). Import fewer episodes.</p>}
          {running && <p className="small muted">Keep this page open while it runs.</p>}

          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead><tr><th align="left">Episode</th><th align="left">Date</th><th align="left">Length</th><th align="left">Status</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.guid} style={{ borderTop: "1px solid var(--border, #eee)" }}>
                  <td>{r.title}</td>
                  <td className="small">{r.pubDate ?? "—"}</td>
                  <td className="small">{mins(r.duration)}</td>
                  <td className="small">
                    {r.state === "queued" && "Queued"}
                    {r.state === "working" && "Importing…"}
                    {r.state === "done" && <>✓ <a href={`/shiur/${r.id}`} target="_blank" rel="noreferrer">View</a>{r.note ? <span className="muted"> · {r.note}</span> : null}</>}
                    {r.state === "skipped" && "Already there"}
                    {r.state === "error" && <span style={{ color: "#b00" }}>✗ {r.note}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {matching.length > 300 && <p className="small muted">Showing the first 300.</p>}
        </>
      )}
    </div>
  );
}
