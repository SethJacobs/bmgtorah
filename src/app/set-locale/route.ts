import { NextResponse, type NextRequest } from "next/server";
import { isLocale, LOCALE_COOKIE } from "@/lib/i18n";

/**
 * No-JS fallback for the language switcher (the header normally switches
 * client-side, see src/components/LangSwitch.tsx).
 *
 * The redirect Location MUST stay relative. Behind the Cloudflare Tunnel
 * req.url's host is localhost:3000, so building an absolute redirect from it
 * (or comparing the referer host against it) sent browsers to
 * https://localhost:3000/ — the site appeared to shut down on language
 * change and only showed the new language after a manual reload.
 */
export function GET(req: NextRequest) {
  const l = req.nextUrl.searchParams.get("l");
  let dest = "/";
  const back = req.headers.get("referer");
  if (back) {
    try {
      const u = new URL(back);
      // Path only: relative to whatever host the browser is actually on,
      // and never an open redirect to another origin.
      if (u.pathname.startsWith("/") && !u.pathname.startsWith("//")) {
        dest = u.pathname + u.search;
      }
    } catch {
      // Unparseable referer: fall through to "/".
    }
  }
  const res = new NextResponse(null, { status: 307, headers: { Location: dest } });
  if (isLocale(l)) res.cookies.set(LOCALE_COOKIE, l, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax" });
  return res;
}
