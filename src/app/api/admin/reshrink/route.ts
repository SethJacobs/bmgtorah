import { NextResponse } from "next/server";
import { getSession, hasRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { deleteObject, getObjectBytes, putObject } from "@/lib/r2";
import { toSpeechMp3 } from "@/lib/transcode";

export const maxDuration = 300;

// Admin-only. Re-encodes a stored shiur's audio to 64 kbps mono MP3 to save storage.
// GET ?list=1 → candidates (largest bitrate first). POST {id} → shrink that one.
export async function GET(req: Request) {
  const { profile } = await getSession();
  if (!hasRole(profile, "editor")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const minBytes = Number(new URL(req.url).searchParams.get("minBytes") ?? 4_000_000);
  const { data } = await createAdminClient().from("shiurim")
    .select("id, title, file_size_bytes, duration_seconds, media_key, media_type")
    .not("media_key", "is", null).gte("file_size_bytes", minBytes).order("file_size_bytes", { ascending: false }).limit(1000);
  const list = (data ?? []).filter((s) => !s.duration_seconds || (s.file_size_bytes * 8) / s.duration_seconds / 1000 > 80);
  return NextResponse.json({ count: list.length, totalBytes: list.reduce((n, s) => n + Number(s.file_size_bytes), 0), list });
}

export async function POST(req: Request) {
  const { profile } = await getSession();
  if (!hasRole(profile, "editor")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { id } = await req.json().catch(() => ({}));
  const db = createAdminClient();
  const { data: s } = await db.from("shiurim").select("id, media_key, file_size_bytes, duration_seconds").eq("id", id).maybeSingle();
  if (!s?.media_key) return NextResponse.json({ error: "No file" }, { status: 404 });

  const original = await getObjectBytes(s.media_key);
  const small = await toSpeechMp3(original, 64);
  if (!small) return NextResponse.json({ error: "Conversion failed or timed out" }, { status: 500 });
  if (small.byteLength >= original.byteLength * 0.9) return NextResponse.json({ ok: true, skipped: true, bytes: original.byteLength });

  const newKey = s.media_key.replace(/\.[a-z0-9]+$/i, "") + "-64k.mp3";
  await putObject(newKey, small, "audio/mpeg");
  // 64 kbps = 8000 bytes/sec, so the new size gives the true length if the old one was missing
  const duration = s.duration_seconds || Math.round(small.byteLength / 8000);
  const { error } = await db.from("shiurim").update({ media_key: newKey, media_type: "audio", file_size_bytes: small.byteLength, duration_seconds: duration }).eq("id", s.id);
  if (error) { await deleteObject(newKey); return NextResponse.json({ error: error.message }, { status: 500 }); }
  await deleteObject(s.media_key);
  return NextResponse.json({ ok: true, before: original.byteLength, after: small.byteLength });
}
