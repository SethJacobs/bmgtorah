import { createAdminClient } from "@/lib/supabase/server";
import PodcastImport from "./PodcastImport";

export const metadata = { title: "Podcast import" };

export default async function PodcastPage() {
  const db = createAdminClient();
  const [{ data: speakers }, { data: series }, { data: cats }, { data: venues }] = await Promise.all([
    db.from("speakers").select("id, name").order("sort_name"),
    db.from("series").select("id, name, speaker_id").order("name"),
    db.from("categories").select("id, name, parent_id").order("name"),
    db.from("venues").select("id, name").order("name"),
  ]);
  const byId = new Map((cats ?? []).map((c) => [c.id, c]));
  const categories = (cats ?? [])
    .map((c) => ({ id: c.id as number, label: c.parent_id ? `${byId.get(c.parent_id)?.name ?? ""} › ${c.name}` : (c.name as string) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return (
    <section>
      <h2>Podcast import</h2>
      <p className="muted">
        Paste a podcast&apos;s RSS feed. Episodes are copied into BMGTorah&apos;s storage and published with their own titles,
        dates and lengths. Already-imported episodes are skipped, so you can run it again later to pick up new ones.
        Only import feeds you have permission to republish.
      </p>
      <PodcastImport
        speakers={(speakers ?? []).map((s) => ({ id: s.id as number, label: s.name as string }))}
        series={(series ?? []).map((s) => ({ id: s.id as number, label: s.name as string, speakerId: s.speaker_id as number | null }))}
        categories={categories}
        venues={(venues ?? []).map((v) => ({ id: v.id as number, label: v.name as string }))}
      />
    </section>
  );
}
