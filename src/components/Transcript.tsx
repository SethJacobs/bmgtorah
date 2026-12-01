"use client";
import { useEffect, useRef, useState } from "react";
import { usePlayer } from "./player/PlayerProvider";
import { useT } from "./I18nProvider";
import { clock } from "@/lib/format";
import { cueAt, type Cue } from "@/lib/captions";
import type { PlayableShiur } from "@/lib/types";

/** English subtitles for a shiur: a note, a "show transcript" toggle, and click-to-jump lines. */
export function Transcript({ shiur }: { shiur: PlayableShiur }) {
  const p = usePlayer();
  const { t } = useT();
  const [data, setData] = useState<{ cues: Cue[]; auto: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch(`/api/captions/${shiur.id}`).then((r) => (r.ok ? r.json() : null)).then((d) => d?.cues?.length && setData({ cues: d.cues, auto: !!d.auto })).catch(() => {});
  }, [shiur.id]);

  const isCurrent = p.current?.id === shiur.id;
  const active = data && isCurrent ? cueAt(data.cues, p.position) : -1;

  // keep the active line in view while the transcript is open
  useEffect(() => {
    if (!open || active < 0 || !listRef.current) return;
    const el = listRef.current.querySelector<HTMLElement>(`[data-i="${active}"]`);
    if (el) listRef.current.scrollTo({ top: el.offsetTop - listRef.current.clientHeight / 3, behavior: "smooth" });
  }, [active, open]);

  if (!data) return null;
  return (
    <section className="transcript">
      <div className="transcript-head">
        <strong>🗨 {t("captions.title")}</strong>
        <button className="btn" onClick={() => setOpen(!open)}>{open ? t("captions.hide") : t("captions.show")}</button>
      </div>
      {data.auto && <p className="small muted" style={{ margin: "6px 0 0" }}>{t("captions.autoNote")}</p>}
      {open && (
        <div className="transcript-list" ref={listRef} dir="ltr">
          {data.cues.map((c, i) => (
            <div key={i} data-i={i} className={`transcript-line${i === active ? " active" : ""}`} onClick={() => p.playAt(shiur, c.s)}>
              <time>{clock(c.s)}</time><span>{c.t}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
