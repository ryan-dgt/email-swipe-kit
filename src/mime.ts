// Raw RFC 822 email -> the parts the pipeline needs.
import PostalMime from "postal-mime";
import { ESP_TOKENS } from "./settings";
import { brandKeyFor, brandNameGuess, countMatches, htmlToText, preheaderFrom, textHash } from "./text";

export interface ParsedEmail {
  messageId: string;
  subject: string;
  fromName: string;
  fromAddress: string;
  replyTo: string;
  brandKey: string;
  rootDomain: string;
  sharedSender: boolean;
  brandGuess: string;
  /** Header Date (ISO). The Gmail receive time is preferred when the bridge sends it. */
  headerDate: string;
  preheader: string;
  listUnsubscribe: boolean;
  esp: string;
  textHash: string;
  /** Letters of live text: too few (image-only emails) and the hash can't tell emails apart. */
  textLetters: number;
  words: number;
  images: number;
  links: number;
  hasHtml: boolean;
}

export interface ParsedFull extends ParsedEmail {
  html: string;
  text: string;
}

const ONE = (v?: string) => (v ?? "").replace(/\s+/g, " ").trim();

/** Which email platform sent it, from tokens in the raw headers (first match wins). */
export function detectEsp(headerText: string): string {
  const h = headerText.toLowerCase();
  for (const [name, tokens] of ESP_TOKENS) if (tokens.some((t) => h.includes(t))) return name;
  return "Unknown";
}

/** Swap cid: images for data: URIs so the screenshot shows inline images (small ones only). */
function inlineCidImages(html: string, attachments: { contentId?: string; mimeType: string; content: ArrayBuffer | Uint8Array | string }[]): string {
  let out = html;
  for (const a of attachments) {
    if (!a.contentId || !a.mimeType.startsWith("image/")) continue;
    const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : new Uint8Array(a.content as ArrayBuffer);
    if (bytes.byteLength > 1_500_000) continue;
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const cid = a.contentId.replace(/^<|>$/g, "");
    out = out.split(`cid:${cid}`).join(`data:${a.mimeType};base64,${btoa(bin)}`);
  }
  return out;
}

export async function parseEmail(raw: ArrayBuffer | Uint8Array | string): Promise<ParsedFull> {
  const email = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const from = email.from && "address" in email.from && email.from.address ? email.from : { name: "", address: "" };
  const fromAddress = (from.address ?? "").toLowerCase();
  const fromName = ONE(from.name);
  const { key, root, shared } = brandKeyFor(fromAddress, fromName);

  const headerText = email.headers.map((h) => `${h.key}: ${h.value}`).join("\n");
  let html = email.html ?? "";
  if (html && email.attachments.length) html = inlineCidImages(html, email.attachments);
  if (!html && email.text) {
    // Plain-text email: wrap it so it can still be rendered and viewed.
    const esc = email.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    html = `<html><body style="margin:0;padding:24px;font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;white-space:pre-wrap;color:#222;background:#fff">${esc}</body></html>`;
  }
  const text = email.html ? htmlToText(email.html) : ONE(email.text) ? (email.text ?? "").trim() : "";
  const replyTo = (email.replyTo ?? []).map((a) => ("address" in a && a.address ? a.address : "")).filter(Boolean).join(", ");

  return {
    messageId: ONE(email.messageId),
    subject: ONE(email.subject) || "(no subject)",
    fromName,
    fromAddress,
    replyTo,
    brandKey: key,
    rootDomain: root,
    sharedSender: shared,
    brandGuess: brandNameGuess(fromName, root),
    headerDate: email.date ? new Date(email.date).toISOString() : new Date().toISOString(),
    preheader: email.html ? preheaderFrom(email.html) : "",
    listUnsubscribe: email.headers.some((h) => h.key === "list-unsubscribe"),
    esp: detectEsp(headerText),
    textHash: await textHash(text),
    textLetters: text.replace(/\[image:[^\]]*\]/g, "").replace(/[^A-Za-z]/g, "").length,
    words: (text.replace(/\[image:[^\]]*\]/g, "").match(/[A-Za-z0-9’']+/g) ?? []).length,
    images: countMatches(email.html ?? "", /<img\b/gi),
    links: countMatches(email.html ?? "", /<a\b[^>]*href/gi),
    hasHtml: !!email.html,
    html,
    text,
  };
}

/** The ParsedEmail without the bulky html/text (small enough for a Workflow step result). */
export function slimParsed(p: ParsedFull): ParsedEmail {
  const { html: _h, text: _t, ...rest } = p;
  return rest;
}
