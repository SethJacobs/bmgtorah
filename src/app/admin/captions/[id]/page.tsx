import Link from "next/link";
import { notFound } from "next/navigation";
import { createAdminClient } from "@/lib/supabase/server";
import { shiurHref } from "@/lib/format";
import type { Cue } from "@/lib/captions";
import CaptionEditor from "./CaptionEditor";

export const metadata = { title: "Subtitles" };

export default async function CaptionsPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  const db = createAdminClient();
  const [{ data: s }, { data: cap }] = await Promise.all([
    db.from("shiurim").select("id, slug, title, language, duration_seconds, speakers(name)").eq("id", id).maybeSingle(),
    db.from("shiur_captions").select("cues, source_lang, auto, updated_at").eq("shiur_id", id).maybeSingle(),
  ]);
  if (!s) notFound();
  const sp = s.speakers as unknown as { name: string } | { name: string }[] | null;
  const speaker = Array.isArray(sp) ? sp[0]?.name : sp?.name;
  return (
    <section>
      <h2>Subtitles: <Link href={shiurHref(s)}>{s.title}</Link></h2>
      <p className="muted">{speaker} · recording marked as {s.language === "yi" ? "Yiddish" : s.language === "he" ? "Hebrew" : "English"}</p>
      <p className="small muted">
        Upload a .vtt or .srt file (for example from <code>scripts/subtitle.sh</code>), then fix any lines and save.
        Lines saved here appear under the player and in the transcript. Leave &ldquo;automatic&rdquo; checked until someone who
        knows the shiur has reviewed it — listeners will see a &ldquo;may contain mistakes&rdquo; note.
      </p>
      <CaptionEditor
        shiurId={s.id}
        initialCues={(cap?.cues as Cue[] | undefined) ?? []}
        initialSourceLang={(cap?.source_lang as "en" | "he" | "yi" | null) ?? (s.language === "en" ? "yi" : s.language)}
        initialAuto={cap?.auto ?? true}
        shiurLanguage={s.language}
      />
    </section>
  );
}
