import "server-only";

export type FeedItem = {
  guid: string;
  title: string;
  pubDate: string | null; // YYYY-MM-DD
  duration: number | null; // seconds
  url: string;
  type: string;
  length: number | null; // bytes, as the feed reports it
  description: string;
};

export type Feed = { title: string; author: string; items: FeedItem[] };

const decode = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]).trim() : "";
};
const attr = (xml: string, name: string, a: string) => {
  const m = xml.match(new RegExp(`<${name}\\s[^>]*\\b${a}="([^"]*)"`, "i"));
  return m ? decode(m[1]) : "";
};
const stripHtml = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function parseDuration(s: string): number | null {
  if (!s) return null;
  const parts = s.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return Math.round(parts.reduce((a, n) => a * 60 + n, 0)) || null;
}

function parseDate(s: string): string | null {
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

export function parseFeed(xml: string): Feed {
  const channel = xml.split(/<item[\s>]/i)[0];
  const items: FeedItem[] = [];
  for (const m of xml.matchAll(/<item[\s>]([\s\S]*?)<\/item>/gi)) {
    const it = m[1];
    const url = attr(it, "enclosure", "url");
    if (!url) continue;
    const len = Number(attr(it, "enclosure", "length"));
    items.push({
      guid: tag(it, "guid") || url,
      title: stripHtml(tag(it, "title")) || "Untitled",
      pubDate: parseDate(tag(it, "pubDate")),
      duration: parseDuration(tag(it, "itunes:duration")),
      url,
      type: attr(it, "enclosure", "type") || "audio/mpeg",
      length: Number.isFinite(len) && len > 0 ? len : null,
      description: stripHtml(tag(it, "description") || tag(it, "itunes:summary")).slice(0, 2000),
    });
  }
  return { title: stripHtml(tag(channel, "title")), author: stripHtml(tag(channel, "itunes:author")), items };
}
