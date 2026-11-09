import { BRAND } from "./settings";
// Plain-text helpers for email HTML: text extraction, preview text, domains, hashes.

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", zwnj: "", zwj: "", shy: "",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…", bull: "•",
  copy: "©", reg: "®", trade: "™", middot: "·", eacute: "é", egrave: "è", aacute: "á", oacute: "ó",
  uacute: "ú", iacute: "í", ntilde: "ñ", uuml: "ü", ouml: "ö", auml: "ä", deg: "°", times: "×",
  rarr: "→", larr: "←", euro: "€", pound: "£", cent: "¢", half: "½", frac12: "½", thinsp: " ", ensp: " ", emsp: " ",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try {
        return Number.isFinite(code) ? String.fromCodePoint(code) : all;
      } catch {
        return all;
      }
    }
    const v = NAMED[e.toLowerCase()];
    return v !== undefined ? v : all;
  });
}

/** Invisible characters email tools use to pad the preview text. */
const INVISIBLE = /[­͏؜ᅟᅠ឴឵᠎​-‏‪-‮⁠-⁯ㅤ﻿ﾠ]/g;

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"));
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : "";
}

function tidy(s: string): string {
  return s
    .replace(INVISIBLE, "")
    .replace(/ /g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Readable text of an HTML email. Image alt text is kept as [image: …]. */
export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<(head|style|script|title|noscript)\b[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<img\b[^>]*>/gi, (tag) => {
    const alt = attr(tag, "alt").replace(INVISIBLE, "").trim();
    return alt.length > 1 ? ` [image: ${alt}] ` : " ";
  });
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<li\b[^>]*>/gi, "\n• ");
  s = s.replace(/<\/(p|div|tr|h[1-6]|li|table|section|article|header|footer|blockquote|center|ul|ol)\s*>/gi, "\n");
  s = s.replace(/<(td|th)\b[^>]*>/gi, " ");
  s = s.replace(/<[^>]+>/g, "");
  return tidy(decodeEntities(s));
}

/** The hidden preview text most marketing emails put first in the body. "" if none found. */
export function preheaderFrom(html: string): string {
  const body = html.replace(/<head\b[\s\S]*?<\/head\s*>/i, "").replace(/<!--[\s\S]*?-->/g, "");
  const re = /<(div|span|td|p)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  let m: RegExpExecArray | null;
  let scanned = 0;
  while ((m = re.exec(body)) && scanned++ < 400) {
    const attrs = m[2];
    const hidden =
      /display\s*:\s*none|max-height\s*:\s*0|opacity\s*:\s*0|visibility\s*:\s*hidden|mso-hide\s*:\s*all/i.test(attrs) ||
      /class\s*=\s*["'][^"']*(preheader|preview|hidden-preheader)[^"']*["']/i.test(attrs);
    if (!hidden) continue;
    const text = htmlToText(m[3]).replace(/\s+/g, " ").trim();
    if (text.length >= 3) return text.slice(0, 250);
  }
  return "";
}

/** Second-level public suffixes we are likely to meet (NZ/AU/UK/US D2C brands). */
const SECOND_LEVEL = new Set([
  "co.nz", "net.nz", "org.nz", "ac.nz", "govt.nz", "geek.nz", "kiwi.nz", "school.nz", "maori.nz",
  "com.au", "net.au", "org.au", "id.au", "asn.au",
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk",
  "co.za", "com.br", "com.mx", "co.jp", "co.in", "com.sg", "com.hk", "co.kr", "com.cn", "com.tw", "co.id", "com.my", "com.ph",
]);

export function rootDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, "").split(".").filter(Boolean);
  if (parts.length <= 2) return parts.join(".");
  const last2 = parts.slice(-2).join(".");
  return SECOND_LEVEL.has(last2) ? parts.slice(-3).join(".") : last2;
}

/** Sender domains shared by many brands (the brand is the display name, not the domain). */
const SHARED_SENDERS = new Set([
  "klaviyomail.com", "kmail-lists.com", "shopifyemail.com", "shopify.com", "myshopify.com", "mailchimpapp.com", "mcsv.net",
  "sendgrid.net", "amazonses.com", "mailgun.org", "substack.com", "beehiiv.com", "convertkit.com", "ck.page", "kit.com",
  "omnisend.com", "omnisrv.com", "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "yahoo.com", "icloud.com",
  "mailerlite.com", "mlsend.com", "hubspotemail.net", "createsend.com", "activecampaign.com", "squarespace-mail.com", "wix.com",
]);

export function slug(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_-]+/g, "-").slice(0, 60) || "unknown";
}

/** Stable key for "which brand is this": its root domain, or name:<slug> for shared senders. */
export function brandKeyFor(fromAddress: string, fromName: string): { key: string; root: string; shared: boolean } {
  const host = (fromAddress.split("@")[1] ?? "").toLowerCase();
  const root = rootDomain(host);
  const shared = !root || SHARED_SENDERS.has(root);
  return { key: shared ? `name:${slug(fromName || host || "unknown")}` : root, root, shared };
}

/** A tidy brand name from the sender's display name ("Gymshark Team" stays as is; we never invent). */
export function brandNameGuess(fromName: string, root: string): string {
  const n = (fromName || "").replace(/^["']|["']$/g, "").trim();
  if (n) return n.slice(0, 80);
  const base = root.split(".")[0] ?? root;
  return base ? base[0].toUpperCase() + base.slice(1) : "Unknown brand";
}

/** Fingerprint of the readable copy (case, digits, punctuation and whitespace ignored) to spot resends. */
export async function textHash(text: string): Promise<string> {
  const norm = text.toLowerCase().replace(/\[image:[^\]]*\]/g, "").replace(/[^a-z]+/g, "");
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm));
  return [...new Uint8Array(buf)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Links that look like "confirm your subscription" buttons. */
export function confirmLinks(html: string): { text: string; url: string }[] {
  const out: { text: string; url: string }[] = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < 3) {
    const href = attr(`<a ${m[1]}>`, "href");
    const text = htmlToText(m[2]).replace(/\s+/g, " ").trim();
    if (!/^https?:\/\//i.test(href)) continue;
    if (/unsubscribe|preferences|privacy|view (this|in) (email|browser)/i.test(text + " " + href)) continue;
    if (/confirm|verify|activate|yes,? (sign|subscribe|i want)|subscribe me|complete (my|your) (sign|subscription)/i.test(text + " " + href))
      out.push({ text: text.slice(0, 80) || "Confirm", url: href });
  }
  return out;
}

export function countMatches(html: string, re: RegExp): number {
  return (html.match(re) ?? []).length;
}

// ---------- dates in the brand's time zone (brand/brand.md time_zone) ----------
// The zone is passed in (default: the brand's) so these stay pure and testable.

/** Calendar date (YYYY-MM-DD) of an instant in the brand's time zone. */
export function localDate(iso: string, tz = BRAND.timeZone): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

/** Local wall time without offset ("2026-11-08T19:02:00"), for Notion dates with time_zone. */
export function localWallTime(iso: string, tz = BRAND.timeZone): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${g("year")}-${g("month")}-${g("day")}T${g("hour")}:${g("minute")}:${g("second")}`;
}

/** "Sat 8 Nov 2026, 7:02 pm" in the brand's time zone. */
export function prettyTime(iso: string, tz = BRAND.timeZone): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  }).format(new Date(iso));
}

/** Whole calendar days from a to b in the brand's time zone. */
export function daysBetween(aIso: string, bIso: string, tz = BRAND.timeZone): number {
  const d = (iso: string) => {
    const [y, m, dd] = localDate(iso, tz).split("-").map(Number);
    return Date.UTC(y, m - 1, dd);
  };
  return Math.round((d(bIso) - d(aIso)) / 86400000);
}
