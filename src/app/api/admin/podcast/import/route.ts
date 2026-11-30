import { NextResponse } from "next/server";
import { getSession, hasRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { isAllowedType, makeKey, putObject } from "@/lib/r2";
import { slugify } from "@/lib/format";
import { toSpeechMp3 } from "@/lib/transcode";

export const maxDuration = 300;

type Body = {
  item: { guid: string; title: string; pubDate: string | null; duration: number | null; url: string; type: string; description: string };
  speakerId: number;
  seriesId: number | null;
  categoryId: number | null;
  venueId: number | null;
  language: "en" | "he" | "yi";
  shrink?: boolean; // re-encode to 64 kbps mono MP3 (default on)
};

const MAX_BYTES = 300 * 1024 * 1024;

// Admin-only. Copies one episode's file into storage and publishes it as a shiur.
export async function POST(req: Request) {
  const { user, profile } = await getSession();
  if (!user || !hasRole(profile, "editor")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const b = (await req.json().catch(() => null)) as Body | null;
  if (!b?.item?.url || !b.item.guid || !Number.isInteger(b.speakerId)) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  const db = createAdminClient();
  const { data: existing } = await db.from("shiurim").select("id").eq("source_guid", b.item.guid).maybeSingle();
  if (existing) return NextResponse.json({ ok: true, id: existing.id, skipped: true, bytes: 0 });

  const res = await fetch(b.item.url, { redirect: "follow", headers: { "User-Agent": "BMGTorah importer" } });
  if (!res.ok) return NextResponse.json({ error: `Download failed (${res.status})` }, { status: 502 });
  const declared = Number(res.headers.get("content-length"));
  if (declared > MAX_BYTES) return NextResponse.json({ error: "File too large for the importer (300 MB max)" }, { status: 413 });
  let body: Uint8Array = new Uint8Array(await res.arrayBuffer());
  const originalBytes = body.byteLength;

  let contentType = (res.headers.get("content-type") || b.item.type || "audio/mpeg").split(";")[0].trim().toLowerCase();
  if (contentType === "audio/mp3" || contentType === "application/octet-stream") contentType = "audio/mpeg";
  if (!isAllowedType(contentType)) return NextResponse.json({ error: `Unsupported file type ${contentType}` }, { status: 415 });

  // Shrink anything above ~80 kbps to 64 kbps mono speech MP3 (videos become audio-only)
  let shrunk = false;
  const kbps = b.item.duration ? (originalBytes * 8) / b.item.duration / 1000 : Infinity;
  if (b.shrink !== false && kbps > 80) {
    const small = await toSpeechMp3(body, 64);
    if (small && small.byteLength < originalBytes) { body = small; contentType = "audio/mpeg"; shrunk = true; }
  }
  const isVideo = contentType.startsWith("video/");
  const ext = isVideo ? (contentType === "video/webm" ? ".webm" : ".mp4") : contentType === "audio/mpeg" ? ".mp3" : contentType.includes("mp4") || contentType.includes("m4a") ? ".m4a" : ".mp3";

  const key = makeKey("shiurim", slugify(b.item.title).slice(0, 60) + ext);
  await putObject(key, body, contentType);

  const title = b.item.title.trim().slice(0, 300);
  const { data: row, error } = await db.from("shiurim").insert({
    slug: slugify(title),
    title,
    speaker_id: b.speakerId,
    series_id: b.seriesId || null,
    venue_id: b.venueId || null,
    recorded_on: b.item.pubDate,
    language: b.language || "en",
    media_type: isVideo ? "video" : "audio",
    media_key: key,
    file_size_bytes: body.byteLength,
    duration_seconds: b.item.duration,
    description: b.item.description || null,
    status: "published",
    uploaded_by: user.id,
    approved_by: user.id,
    source_guid: b.item.guid,
  }).select("id").single();
  if (error || !row) return NextResponse.json({ error: error?.message ?? "Could not save" }, { status: 500 });
  if (b.categoryId) await db.from("shiur_categories").insert({ shiur_id: row.id, category_id: b.categoryId });

  return NextResponse.json({ ok: true, id: row.id, skipped: false, bytes: body.byteLength, originalBytes, shrunk });
}
