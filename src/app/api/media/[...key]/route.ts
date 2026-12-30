import { NextResponse } from "next/server";

// Legacy path: files now live in a public Backblaze B2 bucket served through
// Cloudflare's CDN at media.bmgtorah.us. Redirect there instead of presigning
// B2 URLs, so old links keep working without hitting B2's download cap.
const MEDIA_BASE_URL = (process.env.MEDIA_CDN_BASE_URL ?? "https://media.bmgtorah.us").replace(/\/$/, "");
const MEDIA2_BASE_URL = (process.env.MEDIA2_CDN_BASE_URL ?? "https://media2.bmgtorah.us").replace(/\/$/, "");

export async function GET(_request: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const { key } = await params;
  const path = key.map(decodeURIComponent).join("/");
  if (!/^(oci\/)?(shiurim|sources|images)\/[\w./-]+$/.test(path) || path.includes("..")) {
    return new NextResponse("Not found", { status: 404 });
  }
  const base = path.startsWith("oci/") ? MEDIA2_BASE_URL : MEDIA_BASE_URL;
  return NextResponse.redirect(`${base}/${path}`, {
    status: 302,
    headers: { "Cache-Control": "public, max-age=86400" },
  });
}
