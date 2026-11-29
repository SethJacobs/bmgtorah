import { NextResponse } from "next/server";
import { getSession, hasRole } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/server";
import { parseFeed } from "@/lib/rss";

export const maxDuration = 60;

// Admin-only. Reads a podcast feed and reports its episodes, which are already imported,
// and how much storage the site is using now.
export async function POST(req: Request) {
  const { profile } = await getSession();
  if (!hasRole(profile, "editor")) return NextResponse.json({ error: "Not allowed" }, { status: 403 });
  const { url } = await req.json().catch(() => ({}));
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return NextResponse.json({ error: "Enter a feed URL" }, { status: 400 });

  const res = await fetch(url, { headers: { "User-Agent": "BMGTorah importer" }, redirect: "follow" });
  if (!res.ok) return NextResponse.json({ error: `Feed returned ${res.status}` }, { status: 502 });
  const feed = parseFeed(await res.text());
  if (!feed.items.length) return NextResponse.json({ error: "No episodes found — is this an RSS feed?" }, { status: 400 });

  const db = createAdminClient();
  const guids = feed.items.map((i) => i.guid);
  const imported = new Set<string>();
  for (let i = 0; i < guids.length; i += 300) {
    const { data } = await db.from("shiurim").select("source_guid").in("source_guid", guids.slice(i, i + 300));
    (data ?? []).forEach((r) => r.source_guid && imported.add(r.source_guid as string));
  }
  // Storage in use = sum of file sizes we know about (audio/video plus source sheets are small)
  let usedBytes = 0;
  for (let from = 0; ; from += 1000) {
    const { data } = await db.from("shiurim").select("file_size_bytes").not("file_size_bytes", "is", null).range(from, from + 999);
    (data ?? []).forEach((r) => (usedBytes += Number(r.file_size_bytes) || 0));
    if (!data || data.length < 1000) break;
  }

  return NextResponse.json({
    title: feed.title,
    author: feed.author,
    usedBytes,
    items: feed.items.map((i) => ({ ...i, imported: imported.has(i.guid) })),
  });
}
