// Signed "View email" links (the original HTML served from R2) and Gmail deep links.

async function hmac(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function viewSig(env: { VIEW_SIGNING_KEY: string }, id: string): Promise<string> {
  return hmac(env.VIEW_SIGNING_KEY, `view:${id}`);
}

export async function viewUrl(env: { PUBLIC_URL: string; VIEW_SIGNING_KEY: string }, id: string): Promise<string> {
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/view/${id}?sig=${await viewSig(env, id)}`;
}

/** The email's HTML as source code (same signature as the view link; add &download=1 to save the file). */
export async function htmlUrl(env: { PUBLIC_URL: string; VIEW_SIGNING_KEY: string }, id: string): Promise<string> {
  return `${env.PUBLIC_URL.replace(/\/$/, "")}/html/${id}?sig=${await viewSig(env, id)}`;
}

/** Opens the message in the swipe Gmail account (search by Message-ID works for any account). */
export function gmailUrl(account: string | undefined, messageId: string): string {
  const mid = messageId.replace(/^<|>$/g, "");
  if (!mid) return "";
  const who = account ? encodeURIComponent(account) : "0";
  return `https://mail.google.com/mail/u/${who}/#search/rfc822msgid%3A${encodeURIComponent(mid)}`;
}

/** Constant-time string compare for the ingest key. */
export function sameKey(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
