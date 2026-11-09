// HTTP side of the email swipe file.
//   POST /pending    {ids:[gmailId…]} -> {missing:[…]}   which messages the Gmail bridge still needs to send
//   POST /ingest     raw RFC 822 body + X-Gmail-Id / X-Thread-Id / X-Account / X-Received-At headers
//   POST /reprocess  {ids:[gmailId…]}                   re-run the breakdown (replaces the Notion page)
//   POST /refresh    {brandIds?:[…]}                    re-number + rebuild the funnel (all brands when empty)
//   GET  /status?id= gmailId                            Workflow status for one email
//   GET  /view/<gmailId>?sig=…                          the original email, rendered (signed link used in Notion)
//   GET  /html/<gmailId>?sig=…[&download=1]             the same email as HTML source code (signed link used in Notion)
//   GET  /file/<gmailId>/<name>                         email.html | screenshot.jpg | hero.jpg | breakdown.json | text.txt | meta.json
// Every POST, /status and /file need Authorization: Bearer <INGEST_KEY>.
import { gmailUrl, sameKey, viewSig } from "./links";
import type { EmailParams } from "./workflow";

export { EmailWorkflow } from "./workflow";

const ID = /^[0-9a-zA-Z_-]{6,64}$/;
const MAX_EMAIL_BYTES = 30 * 1024 * 1024;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), { status, headers: { "content-type": "application/json; charset=utf-8" } });

function authed(req: Request, env: Env): boolean {
  const h = req.headers.get("authorization") ?? "";
  return sameKey(h.replace(/^Bearer\s+/i, ""), env.INGEST_KEY);
}

const rawKey = (id: string) => `raw/${id}.eml`;
const instanceId = (id: string) => `m-${id}`;

async function startWorkflow(env: Env, id: string, params: EmailParams, suffix = ""): Promise<"started" | "exists"> {
  try {
    await env.EMAIL_WORKFLOW.create({ id: `${instanceId(id)}${suffix}`, params });
    return "started";
  } catch (e) {
    if (/already exists|duplicate/i.test(String(e))) return "exists";
    throw e;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/" || path === "/health") return json({ ok: true, service: "email-swipe" });

    // Signed link to the original email (safe to open: scripts can't run, links open in a new tab).
    const view = path.match(/^\/view\/([0-9a-zA-Z_-]{6,64})$/);
    if (view && req.method === "GET") {
      const id = view[1];
      if (url.searchParams.get("sig") !== (await viewSig(env, id))) return new Response("Not found", { status: 404 });
      const obj = await env.STORE.get(`mail/${id}/email.html`);
      if (!obj) return new Response("Not found", { status: 404 });
      let html = await obj.text();
      html = /<head[^>]*>/i.test(html) ? html.replace(/<head([^>]*)>/i, `<head$1><base target="_blank">`) : `<base target="_blank">${html}`;
      return new Response(html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "sandbox allow-popups allow-popups-to-escape-sandbox; script-src 'none'; object-src 'none'",
          "referrer-policy": "no-referrer",
          "x-robots-tag": "noindex",
          "cache-control": "private, max-age=3600",
        },
      });
    }

    // The same email as source code: view it in the browser, or &download=1 to save the .html file.
    const src = path.match(/^\/html\/([0-9a-zA-Z_-]{6,64})$/);
    if (src && req.method === "GET") {
      const id = src[1];
      if (url.searchParams.get("sig") !== (await viewSig(env, id))) return new Response("Not found", { status: 404 });
      const obj = await env.STORE.get(`mail/${id}/email.html`);
      if (!obj) return new Response("Not found", { status: 404 });
      const dl = url.searchParams.has("download");
      const name = (url.searchParams.get("name") || id).replace(/[^\w.-]+/g, "-").slice(0, 80);
      return new Response(obj.body, {
        headers: {
          "content-type": dl ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
          ...(dl ? { "content-disposition": `attachment; filename="${name}.html"` } : {}),
          "x-content-type-options": "nosniff",
          "referrer-policy": "no-referrer",
          "x-robots-tag": "noindex",
          "cache-control": "private, max-age=3600",
        },
      });
    }

    if (!authed(req, env)) return json({ error: "unauthorised" }, 401);

    // Raw files for the local swipe library (scripts/pull-library.mjs).
    const file = path.match(/^\/file\/([0-9a-zA-Z_-]{6,64})\/([a-z.]+)$/);
    if (file && req.method === "GET") {
      const keys: Record<string, string> = {
        "email.html": "email.html", "text.txt": "text.txt", "meta.json": "meta.json", "breakdown.json": "breakdown.json",
        "screenshot.jpg": "shots/full.jpg", "hero.jpg": "shots/hero.jpg",
      };
      const k = keys[file[2]];
      const obj = k ? await env.STORE.get(`mail/${file[1]}/${k}`) : null;
      if (!obj) return json({ error: "not found" }, 404);
      return new Response(obj.body, { headers: { "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream" } });
    }

    if (path === "/pending" && req.method === "POST") {
      const body = await req.json<{ ids?: unknown }>().catch(() => ({ ids: [] }));
      const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x): x is string => typeof x === "string" && ID.test(x)).slice(0, 1000);
      const missing: string[] = [];
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        const heads = await Promise.all(chunk.map((id) => env.STORE.head(rawKey(id))));
        chunk.forEach((id, k) => heads[k] || missing.push(id));
      }
      return json({ missing, checked: ids.length });
    }

    if (path === "/ingest" && req.method === "POST") {
      const id = req.headers.get("x-gmail-id") ?? "";
      if (!ID.test(id)) return json({ error: "X-Gmail-Id header missing or malformed" }, 400);
      const len = Number(req.headers.get("content-length") || 0);
      if (len > MAX_EMAIL_BYTES) return json({ error: "email too large" }, 413);
      const raw = await req.arrayBuffer();
      if (raw.byteLength < 50) return json({ error: "empty body" }, 400);
      if (raw.byteLength > MAX_EMAIL_BYTES) return json({ error: "email too large" }, 413);
      const recv = req.headers.get("x-received-at") ?? "";
      const receivedAt = /^\d{10,13}$/.test(recv) ? new Date(Number(recv.length === 10 ? Number(recv) * 1000 : recv)).toISOString() : recv;
      const params: EmailParams = {
        gmailId: id,
        rawKey: rawKey(id),
        threadId: req.headers.get("x-thread-id") ?? undefined,
        account: req.headers.get("x-account") ?? undefined,
        receivedAt: receivedAt && !isNaN(Date.parse(receivedAt)) ? receivedAt : undefined,
      };
      await env.STORE.put(rawKey(id), raw, {
        httpMetadata: { contentType: "message/rfc822" },
        customMetadata: { receivedAt: params.receivedAt ?? "", account: params.account ?? "", threadId: params.threadId ?? "" },
      });
      let state: string;
      try {
        state = await startWorkflow(env, id, params);
      } catch (e) {
        // Forget the copy so /pending offers this email again on the bridge's next run.
        await env.STORE.delete(rawKey(id)).catch(() => undefined);
        return json({ error: `could not start: ${String(e).slice(0, 200)}` }, 503);
      }
      return json({ ok: true, id, state });
    }

    if (path === "/reprocess" && req.method === "POST") {
      const body = await req.json<{ ids?: unknown }>().catch(() => ({ ids: [] }));
      const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x): x is string => typeof x === "string" && ID.test(x)).slice(0, 100);
      const out: Record<string, string> = {};
      for (const id of ids) {
        const raw = await env.STORE.head(rawKey(id));
        if (!raw) {
          out[id] = "no raw email stored";
          continue;
        }
        const m = raw.customMetadata ?? {};
        out[id] = await startWorkflow(
          env, id,
          { gmailId: id, rawKey: rawKey(id), reprocess: true, receivedAt: m.receivedAt || undefined, account: m.account || undefined, threadId: m.threadId || undefined },
          `-r${Date.now()}`,
        );
      }
      return json({ ok: true, results: out });
    }

    // Re-number + rebuild the funnel for some or all brands (e.g. after filling in "Signed up" dates).
    if (path === "/refresh" && req.method === "POST") {
      const body = await req.json<{ brandIds?: unknown }>().catch(() => ({ brandIds: [] }));
      const brandIds = (Array.isArray(body.brandIds) ? body.brandIds : []).filter((x): x is string => typeof x === "string" && /^[0-9a-f-]{32,36}$/i.test(x));
      const instance = `refresh-${Date.now()}`;
      await env.EMAIL_WORKFLOW.create({ id: instance, params: { gmailId: "", rawKey: "", refresh: { brandIds } } });
      return json({ ok: true, instance, brands: brandIds.length || "all", status: `/status?id=refresh&instance=${instance}` });
    }

    if (path === "/status" && req.method === "GET") {
      const id = url.searchParams.get("id") ?? "";
      if (!ID.test(id)) return json({ error: "?id= gmail id required" }, 400);
      const instance = url.searchParams.get("instance") || instanceId(id);
      try {
        const st = await (await env.EMAIL_WORKFLOW.get(instance)).status();
        return json({ id, instance, ...st });
      } catch (e) {
        return json({ id, instance, error: String(e).slice(0, 300) }, 404);
      }
    }

    return json({ error: "not found", routes: ["/pending", "/ingest", "/reprocess", "/status", "/view/<id>"], gmail: gmailUrl(undefined, "") || undefined }, 404);
  },
} satisfies ExportedHandler<Env>;
