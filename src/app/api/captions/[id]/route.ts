import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

// Public. Returns a published shiur's subtitles, or 404 if it has none.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
  const supabase = await createClient();
  const { data } = await supabase.from("shiur_captions").select("lang, source_lang, cues, auto").eq("shiur_id", id).maybeSingle();
  if (!data || !Array.isArray(data.cues) || !data.cues.length) return NextResponse.json({ error: "No captions" }, { status: 404 });
  return NextResponse.json(data, { headers: { "Cache-Control": "public, max-age=300, stale-while-revalidate=3600" } });
}
