// One durable Workflow instance per email:
//   parse -> already filed? -> skip rules -> brand -> opt-in / resend shortcuts ->
//   screenshot -> brand history -> Claude breakdown (Batch API) -> Notion page -> tidy up.
// Every step retries on its own, so a slow batch, a Notion 5xx or a browser hiccup never loses an email.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { resolveBrand, type BrandRef } from "./brand";
import { buildBreakdownRequest, parseBreakdown, type Breakdown, type HistoryItem } from "./breakdown";
import { batchEnded, batchResult, callDirect, cancelBatch, costOf, customId, submitBatch, type AgentRequest, type SlimMessage } from "./claude";
import { parseEmail, slimParsed, type ParsedEmail } from "./mime";
import { computeCadence, gapLabel } from "./cadence";
import {
  allBrands, applyNumbers, brandEmails, createEmailPage, fillBrand, findEmailByGmailId, getBrand, richText as rt, trashPage, uploadBytes,
  writeFunnel, type EmailPageInput, type PageLinks, type Ref,
} from "./notion";
import { renderEmail, type Shots } from "./render";
import { BREAKDOWN, SETTINGS } from "./settings";
import { confirmLinks, daysBetween, slug } from "./text";
import { gmailUrl, htmlUrl, viewUrl } from "./links";

export interface EmailParams {
  gmailId: string;
  rawKey: string;
  /** Refresh mode (POST /refresh): re-number + rebuild the funnel for these brands (all when empty). No email. */
  refresh?: { brandIds?: string[] };
  threadId?: string;
  account?: string;
  receivedAt?: string;
  reprocess?: boolean;
}

export interface EmailResult {
  status: "analysed" | "text-only" | "duplicate" | "skipped" | "opt-in" | "resend" | "failed" | "refreshed";
  page?: string;
  aiCost?: number;
  error?: string;
}

const RETRY = { retries: { limit: 5, delay: "10 seconds" as const, backoff: "exponential" as const }, timeout: "2 minutes" as const };
const BRAND = { retries: { limit: 10, delay: "15 seconds" as const, backoff: "constant" as const }, timeout: "2 minutes" as const };
const RENDER = { retries: { limit: 3, delay: "30 seconds" as const, backoff: "exponential" as const }, timeout: "3 minutes" as const };
const CLAUDE = { retries: { limit: 3, delay: "30 seconds" as const, backoff: "exponential" as const }, timeout: "10 minutes" as const };

async function r2Text(store: R2Bucket, key: string): Promise<string> {
  const o = await store.get(key);
  return o ? await o.text() : "";
}

async function r2Base64(store: R2Bucket, key: string): Promise<string> {
  const o = await store.get(key);
  if (!o) throw new Error(`missing ${key}`);
  const bytes = new Uint8Array(await o.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const hashKey = (m: ParsedEmail) => `hash/${encodeURIComponent(m.brandKey)}/${m.textHash}.json`;

export class EmailWorkflow extends WorkflowEntrypoint<Env, EmailParams> {
  private aiCost = 0;

  async run(event: WorkflowEvent<EmailParams>, step: WorkflowStep): Promise<EmailResult> {
    this.aiCost = 0;
    const env = this.env;
    const p = event.payload;
    if (p.refresh) return this.runRefresh(step, p.refresh.brandIds ?? []);
    const id = p.gmailId;
    const base = `mail/${id}`;

    // 1. Parse the raw email; keep html/text in R2, pass only the small metadata between steps.
    const meta = await step.do("parse email", RETRY, async () => {
      const obj = await env.STORE.get(p.rawKey);
      if (!obj) throw new NonRetryableError(`raw email missing: ${p.rawKey}`);
      const parsed = await parseEmail(await obj.arrayBuffer());
      await env.STORE.put(`${base}/email.html`, parsed.html, { httpMetadata: { contentType: "text/html; charset=utf-8" } });
      await env.STORE.put(`${base}/text.txt`, parsed.text, { httpMetadata: { contentType: "text/plain; charset=utf-8" } });
      const slimmed = slimParsed(parsed);
      await env.STORE.put(`${base}/meta.json`, JSON.stringify({ ...slimmed, params: p }), { httpMetadata: { contentType: "application/json" } });
      return slimmed;
    });
    const receivedAt = p.receivedAt && !isNaN(Date.parse(p.receivedAt)) ? new Date(p.receivedAt).toISOString() : meta.headerDate;
    const links: PageLinks = { view: await viewUrl(env, id), gmail: gmailUrl(p.account, meta.messageId), html: await htmlUrl(env, id) };
    const page = (i: Omit<EmailPageInput, "gmailId" | "meta" | "receivedAt" | "links">): EmailPageInput => ({ gmailId: id, meta, receivedAt, links, ...i });

    // 2. Already in Notion? (re-ingest is a no-op; /reprocess replaces the old page)
    const existing = await step.do("notion: already filed?", RETRY, () => findEmailByGmailId(env, id));
    if (existing && !p.reprocess) return { status: "duplicate", page: existing.url };
    if (existing && p.reprocess) await step.do("notion: trash old page", RETRY, async () => (await trashPage(env, existing.id), true));

    // 3. Account mail (Google sign-in notices etc.) is stored but never filed.
    const host = meta.fromAddress.split("@")[1] ?? "";
    if (SETTINGS.skip.senderDomains.some((d) => host === d || host.endsWith(`.${d}`))) return { status: "skipped" };

    let brand: BrandRef | null = null;
    try {
      brand = await step.do("brand: find or create", BRAND, () => resolveBrand(env, env.STORE, meta, event.instanceId));

      // 4. Double opt-in confirmation: file it with the confirm link pulled out, no Claude call.
      if (new RegExp(SETTINGS.skip.confirmSubject, "i").test(meta.subject)) {
        const pg = await step.do("notion: opt-in page", RETRY, async () => {
          const found = confirmLinks(await r2Text(env.STORE, `${base}/email.html`));
          return createEmailPage(env, page({
            brandId: brand!.id,
            pipeline: "🔗 Opt-in",
            noteEmoji: "🔗",
            note: [...rt("Opt-in confirmation. ", { bold: true }), ...rt(found.length ? "Click the link below (or the button in Gmail) to confirm, otherwise this brand never sends anything else." : "No confirm link found automatically: open it in Gmail and click the button.")],
            extraBlocks: found.map((l) => ({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: rt(l.text, { link: l.url }) } })),
          }));
        });
        await this.tidyBrand(step, brand, null);
        return { status: "opt-in", page: pg.url };
      }

      // 5. Same copy as an email we already broke down = a resend (usually to non-openers, new subject).
      const original = meta.textLetters >= 150
        ? await step.do("resend check", RETRY, async () => {
            const o = await env.STORE.get(hashKey(meta));
            if (!o) return null;
            const rec = await o.json<{ gmailId: string; url: string; subject: string; receivedAt: string }>();
            if (rec.gmailId === id || Math.abs(daysBetween(rec.receivedAt, receivedAt)) > SETTINGS.resend.windowDays) return null;
            return rec;
          })
        : null;
      if (original) {
        const pg = await step.do("notion: resend page", RETRY, () =>
          createEmailPage(env, page({
            brandId: brand!.id,
            pipeline: "🔁 Resend",
            noteEmoji: "🔁",
            note: [
              ...rt("Resend of ", { bold: true }), ...rt(original.subject, { link: original.url }),
              ...rt(` (${Math.abs(daysBetween(original.receivedAt, receivedAt))} days later). `),
              ...rt(original.subject.trim() === meta.subject.trim() ? "Same subject line." : `Subject changed from "${original.subject}" to "${meta.subject}".`),
            ],
          })),
        );
        await this.tidyBrand(step, brand, null);
        return { status: "resend", page: pg.url };
      }

      // 6. Screenshot (full email for Notion, hero for the card, tiles for Claude). Text-only if it fails.
      let shots: Shots | null = null;
      try {
        shots = await step.do("render screenshot", RENDER, async () =>
          renderEmail(env.BROWSER, env.STORE, await r2Text(env.STORE, `${base}/email.html`), `${base}/shots`, SETTINGS.render),
        );
      } catch (e) {
        console.warn("render failed, continuing text-only", id, String(e).slice(0, 300));
      }

      // 7. Where this email sits in the brand's sequence, and what came before.
      const seq = await step.do("notion: brand history", RETRY, async () => {
        const [rows, row] = await Promise.all([brandEmails(env, brand!.id), getBrand(env, brand!.id)]);
        const others = rows.filter((r) => r.id !== existing?.id);
        // Place this email among the brand's others to get its day number and position.
        const c = computeCadence(
          [...others, { id: "__this__", url: "", received: receivedAt, subject: meta.subject, type: "", stage: "", pipeline: "" }],
          row.signedUp,
        );
        const me = c.rows.find((r) => r.id === "__this__")!;
        const history: HistoryItem[] = c.rows
          .filter((r) => r.num < me.num)
          .slice(-BREAKDOWN.history_size)
          .map((r) => ({ day: r.day, gap: gapLabel(r.gapHours), received: r.received, subject: r.subject.slice(0, 160), type: r.type, stage: r.stage }));
        return { dayNumber: me.day, emailNumber: me.num, gap: gapLabel(me.gapHours), history };
      });

      // 8. The breakdown.
      const build = async (): Promise<AgentRequest> =>
        buildBreakdownRequest({
          meta,
          receivedAt,
          dayNumber: seq.dayNumber,
          emailNumber: seq.emailNumber,
          gap: seq.gap,
          history: seq.history,
          text: await r2Text(env.STORE, `${base}/text.txt`),
          tiles: shots ? await Promise.all(shots.tileKeys.map((k) => r2Base64(env.STORE, k))) : [],
        });
      let res = await this.callClaude(step, `breakdown ${id}`, build, !BREAKDOWN.batch);
      let breakdown: Breakdown | null = res.stop_reason === "refusal" ? null : parseBreakdown(res);
      if (!breakdown) {
        // Refusals and odd outputs get one direct retry (with the server-side refusal fallback).
        res = await this.callClaude(step, `breakdown ${id} (direct retry)`, build, true);
        breakdown = res.stop_reason === "refusal" ? null : parseBreakdown(res);
      }
      if (breakdown)
        await step.do("store breakdown", RETRY, async () => {
          // Kept next to the HTML so the local swipe library can pair code with its analysis.
          await env.STORE.put(`${base}/breakdown.json`, JSON.stringify({ ...breakdown, _subject: meta.subject, _receivedAt: receivedAt }, null, 2), {
            httpMetadata: { contentType: "application/json" },
          });
          return true;
        });
      if (!breakdown) throw new NonRetryableError(`no usable breakdown (stop: ${res.stop_reason}${res.stop_details?.category ? `, ${res.stop_details.category}` : ""})`);

      // 9. The Notion page (uploads happen in the same step: Notion wants them attached within the hour).
      const pipeline = shots ? "✅ Analysed" : "🖼️ Text only";
      const bd = breakdown;
      const pg: Ref = await step.do("notion: create page", RETRY, async () => {
        const file = slug(`${meta.brandGuess}-${meta.subject}`).slice(0, 60);
        const full = shots ? await uploadBytes(env, await (await env.STORE.get(shots.fullKey))!.arrayBuffer(), `${file}.jpg`, "image/jpeg") : null;
        const hero = shots ? await uploadBytes(env, await (await env.STORE.get(shots.heroKey))!.arrayBuffer(), `${file}-top.jpg`, "image/jpeg") : null;
        // The .html itself (skipped if it's over the 5 MB upload limit, e.g. huge inlined images; the link still works).
        const htmlObj = await env.STORE.get(`${base}/email.html`);
        const htmlBytes = htmlObj ? await htmlObj.arrayBuffer() : null;
        const htmlFile = htmlBytes && htmlBytes.byteLength <= 4.8 * 1024 * 1024 ? await uploadBytes(env, htmlBytes, `${file}.html`, "text/html") : null;
        return createEmailPage(env, page({ brandId: brand!.id, pipeline, breakdown: bd, aiCost: this.aiCost, fullUploadId: full, heroUploadId: hero, htmlUploadId: htmlFile }));
      });

      await step.do("index for resends", RETRY, async () => {
        if (meta.textLetters >= 150)
          await env.STORE.put(hashKey(meta), JSON.stringify({ gmailId: id, url: pg.url, subject: meta.subject, receivedAt }), { httpMetadata: { contentType: "application/json" } });
        return true;
      });
      await this.tidyBrand(step, brand, breakdown);
      return { status: shots ? "analysed" : "text-only", page: pg.url, aiCost: this.aiCost };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("email failed", id, msg);
      // Leave a visible marker in Notion so nothing disappears silently (best effort).
      try {
        const pg = await step.do("notion: failed page", { retries: { limit: 2, delay: "10 seconds" as const }, timeout: "2 minutes" as const }, () =>
          createEmailPage(env, page({
            brandId: brand?.id ?? null,
            pipeline: "⚠️ Failed",
            noteEmoji: "⚠️",
            note: [...rt("This email could not be broken down. ", { bold: true }), ...rt(msg.slice(0, 1500)), ...rt("\nRe-run it with POST /reprocess once fixed.")],
          })),
        );
        return { status: "failed", page: pg.url, error: msg, aiCost: this.aiCost };
      } catch {
        throw e;
      }
    }
  }

  /** Fill the brand's empty fields, then re-number its emails and rebuild its funnel. */
  private async tidyBrand(step: WorkflowStep, brand: BrandRef, b: Breakdown | null) {
    const env = this.env;
    if (b) {
      await step.do("brand: fill details", RETRY, async () => {
        const row = await getBrand(env, brand.id);
        await fillBrand(env, row, { name: b.brand_name, category: b.brand_category, whatTheySell: b.what_they_sell }, brand.guessName);
        return true;
      });
    }
    await this.funnel(step, brand.id, "");
  }

  /** Day # / Brand email # / Gap (hrs) on every email of the brand, then its cadence + funnel table. */
  private async funnel(step: WorkflowStep, brandId: string, suffix: string) {
    const env = this.env;
    await step.do(`brand: funnel${suffix}`, RETRY, async () => {
      const [rows, row] = await Promise.all([brandEmails(env, brandId), getBrand(env, brandId)]);
      if (!rows.length) return 0;
      const c = computeCadence(rows, row.signedUp);
      const changed = await applyNumbers(env, rows, c);
      await writeFunnel(env, brandId, c);
      return changed;
    });
  }

  /** POST /refresh: rebuild the funnel for some or all brands (e.g. after filling in Signed up dates). */
  private async runRefresh(step: WorkflowStep, brandIds: string[]): Promise<EmailResult> {
    const ids = brandIds.length ? brandIds : await step.do("brands: list", RETRY, async () => (await allBrands(this.env)).map((b) => b.id));
    for (let i = 0; i < ids.length; i++) await this.funnel(step, ids[i], ` ${i + 1}/${ids.length}`);
    return { status: "refreshed", page: `${ids.length} brands` };
  }

  /** One Claude call: Message Batches API (50% off) with polling sleeps, or direct. */
  private async callClaude(step: WorkflowStep, label: string, build: () => Promise<AgentRequest>, direct = false): Promise<SlimMessage> {
    const env = this.env;
    if (direct) {
      const m = await step.do(label, CLAUDE, async () => callDirect(env, await build()));
      this.aiCost += costOf(m);
      return m;
    }
    const batchId = await step.do(`${label}: submit batch`, RETRY, async () => submitBatch(env, customId(label), await build()));
    const polls = SETTINGS.batch.pollSeconds;
    const maxWait = SETTINGS.batch.repeatLastPollUntilHours * 3600;
    let waited = 0;
    let ended = false;
    for (let i = 0; waited < maxWait; i++) {
      const secs = Number(env.BATCH_POLL_SECONDS || 0) || polls[Math.min(i, polls.length - 1)];
      await step.sleep(`${label}: wait ${i + 1}`, `${secs} seconds`);
      waited += secs;
      ended = await step.do(`${label}: check ${i + 1}`, RETRY, () => batchEnded(env, batchId));
      if (ended) break;
    }
    if (!ended) await step.do(`${label}: cancel stale batch`, RETRY, async () => (await cancelBatch(env, batchId), true));
    const res = ended ? await step.do(`${label}: batch result`, RETRY, () => batchResult(env, batchId)) : { error: "batch did not finish in time" };
    if ("error" in res) {
      console.warn("batch failed, calling directly", label, res.error);
      const m = await step.do(`${label} (direct after batch)`, CLAUDE, async () => callDirect(env, await build()));
      this.aiCost += costOf(m);
      return m;
    }
    this.aiCost += costOf(res);
    return res;
  }
}
