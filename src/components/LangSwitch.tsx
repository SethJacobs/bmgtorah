"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LOCALES, LOCALE_COOKIE, LOCALE_NAMES, dirOf, type Locale } from "@/lib/i18n";

/**
 * Language switcher.
 *
 * Switches in place: sets the locale cookie from the client and asks Next to
 * re-render the server components (router.refresh). No navigation, no blank
 * page, and client state (the audio player) is preserved.
 *
 * The href still points at /set-locale so switching works without JS; that
 * route redirects with a relative Location (see src/app/set-locale/route.ts).
 * Previously the plain link navigated to /set-locale, which redirected to
 * https://localhost:3000/ behind the Cloudflare Tunnel — the site appeared
 * to shut down until the user reloaded.
 */
export function LangSwitch({ locale, label }: { locale: Locale; label: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [optimistic, setOptimistic] = useState<Locale | null>(null);
  const active = optimistic ?? locale;

  function switchTo(e: React.MouseEvent, l: Locale) {
    e.preventDefault();
    if (l === active) return;
    setOptimistic(l);
    document.cookie = `${LOCALE_COOKIE}=${l}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
    // Flip direction immediately; the refresh below re-renders the layout
    // with the same lang/dir, so there is no flash of wrong-direction UI.
    document.documentElement.lang = l;
    document.documentElement.dir = dirOf(l);
    startTransition(() => {
      router.refresh();
    });
  }

  return (
    <nav className="lang-switch" aria-label={label} aria-busy={pending}>
      {LOCALES.map((l) => (
        <a
          key={l}
          href={`/set-locale?l=${l}`}
          onClick={(e) => switchTo(e, l)}
          className={[l === active ? "active" : "", pending && l === active ? "pending" : ""].join(" ").trim()}
          lang={l}
          aria-current={l === active ? "true" : undefined}
        >
          {LOCALE_NAMES[l]}
        </a>
      ))}
    </nav>
  );
}
