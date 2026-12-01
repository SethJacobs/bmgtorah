"use server";
import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import type { Cue } from "@/lib/captions";

type Lang = "en" | "he" | "yi";

export async function saveCaptions(input: { shiurId: number; cues: Cue[]; sourceLang: Lang | null; auto: boolean; setShiurLanguage: boolean }) {
  const { user } = await requireRole("editor");
  const cues = (input.cues ?? [])
    .filter((c) => Number.isFinite(c.s) && Number.isFinite(c.e) && typeof c.t === "string" && c.t.trim())
    .map((c) => ({ s: Math.max(0, Math.round(c.s * 100) / 100), e: Math.max(0, Math.round(c.e * 100) / 100), t: c.t.trim().slice(0, 500) }))
    .sort((a, b) => a.s - b.s);
  const db = createAdminClient();
  if (!cues.length) {
    await db.from("shiur_captions").delete().eq("shiur_id", input.shiurId);
  } else {
    const { error } = await db.from("shiur_captions").upsert({
      shiur_id: input.shiurId, lang: "en", source_lang: input.sourceLang, cues, auto: input.auto, updated_at: new Date().toISOString(), updated_by: user.id,
    });
    if (error) return { ok: false as const, error: error.message };
  }
  if (input.setShiurLanguage && input.sourceLang) await db.from("shiurim").update({ language: input.sourceLang }).eq("id", input.shiurId);
  revalidatePath(`/shiur/${input.shiurId}`);
  return { ok: true as const, count: cues.length };
}
