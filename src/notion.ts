// Notion: Brands + Emails data sources (API 2025-09-03), image uploads, page bodies.
import type { Breakdown } from "./breakdown";
import { gapLabel, sentLabel, type Cadence } from "./cadence";
import type { ParsedEmail } from "./mime";
import { BRAND } from "./settings";
import { localWallTime, prettyTime } from "./text";

let API = "https://api.notion.com/v1";
export function setNotionBase(base?: string) {
  if (base) API = base.replace(/\/$/, "");
}
const VERSION = "2025-09-03";

export interface NotionEnv {
  NOTION_TOKEN: string;
  NOTION_EMAILS_DS: string;
  NOTION_BRANDS_DS: string;
}

async function notion(env: NotionEnv, path: string, body?: unknown, method = "POST"): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.NOTION_TOKEN}`,
        "Notion-Version": VERSION,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1000 * (Number(res.headers.get("retry-after")) || 1 + attempt)));
      continue;
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`Notion ${res.status} on ${method} ${path.split("?")[0]}: ${text.slice(0, 400)}`);
    return text ? JSON.parse(text) : {};
  }
}

export const plain = (arr: any[] = []) => (arr ?? []).map((t: any) => t?.plain_text ?? t?.text?.content ?? "").join("");

// ---------- rich text + blocks ----------

type RT = { type: "text"; text: { content: string; link?: { url: string } | null }; annotations?: Record<string, boolean | string> };

export function rt(content: string, o: { bold?: boolean; italic?: boolean; code?: boolean; link?: string; color?: string } = {}): RT[] {
  const out: RT[] = [];
  const s = content ?? "";
  for (let i = 0; i < Math.max(s.length, 1); i += 1900) {
    const item: RT = { type: "text", text: { content: s.slice(i, i + 1900) } };
    if (o.link) item.text.link = { url: o.link };
    if (o.bold || o.italic || o.code || o.color) item.annotations = { bold: !!o.bold, italic: !!o.italic, code: !!o.code, color: o.color ?? "default" };
    out.push(item);
  }
  return out.slice(0, 100);
}
const cap100 = (r: RT[]) => r.slice(0, 100);
const block = (type: string, payload: Record<string, unknown>) => ({ object: "block", type, [type]: payload });
const h2 = (t: string) => block("heading_2", { rich_text: rt(t) });
const h3 = (t: string) => block("heading_3", { rich_text: rt(t) });
const para = (t: string | RT[]) => block("paragraph", { rich_text: typeof t === "string" ? rt(t) : cap100(t) });
const bullet = (t: string | RT[]) => block("bulleted_list_item", { rich_text: typeof t === "string" ? rt(t) : cap100(t) });
const numbered = (t: string | RT[]) => block("numbered_list_item", { rich_text: typeof t === "string" ? rt(t) : cap100(t) });
const quote = (t: string) => block("quote", { rich_text: rt(t) });
const callout = (t: RT[], emoji: string, color = "default") => block("callout", { rich_text: cap100(t), icon: { type: "emoji", emoji }, color });
const toggle = (title: string, children: any[]) => block("toggle", { rich_text: rt(title, { bold: true }), children: children.slice(0, 100) });
const divider = () => block("divider", {});
const kv = (k: string, v: string, link?: string) => bullet([...rt(`${k}: `, { bold: true }), ...rt(v || "(none)", link ? { link } : {})]);

function paragraphs(text: string): any[] {
  const out: any[] = [];
  for (const chunk of (text ?? "").trim().split(/\n{2,}/)) {
    const c = chunk.trim();
    if (!c) continue;
    if (/^#{1,3}\s/.test(c) && !c.includes("\n")) out.push(h3(c.replace(/^#{1,3}\s*/, "")));
    else for (let i = 0; i < c.length; i += 1900) out.push(para(c.slice(i, i + 1900)));
  }
  return out;
}

// ---------- lookups ----------

export interface Ref {
  id: string;
  url: string;
}

export async function findEmailByGmailId(env: NotionEnv, gmailId: string): Promise<Ref | null> {
  const r = await notion(env, `/data_sources/${env.NOTION_EMAILS_DS}/query`, {
    filter: { property: "Gmail ID", rich_text: { equals: gmailId } },
    page_size: 1,
  });
  const hit = r.results?.[0];
  return hit ? { id: hit.id, url: hit.url } : null;
}

export async function trashPage(env: NotionEnv, pageId: string): Promise<void> {
  await notion(env, `/pages/${pageId}`, { in_trash: true }, "PATCH");
}

export interface BrandRow extends Ref {
  name: string;
  key: string;
  category: string;
  whatTheySell: string;
  esp: string;
  website: string;
  signedUp: string | null;
}

function brandRow(pg: any): BrandRow {
  const p = pg.properties ?? {};
  return {
    id: pg.id,
    url: pg.url,
    name: plain(p.Name?.title),
    key: plain(p.Domain?.rich_text),
    category: p.Category?.select?.name ?? "",
    whatTheySell: plain(p["What they sell"]?.rich_text),
    esp: p.ESP?.select?.name ?? "",
    website: p.Website?.url ?? "",
    signedUp: p["Signed up"]?.date?.start ?? null,
  };
}

export async function findBrand(env: NotionEnv, key: string): Promise<BrandRow | null> {
  const r = await notion(env, `/data_sources/${env.NOTION_BRANDS_DS}/query`, {
    filter: { property: "Domain", rich_text: { equals: key } },
    sorts: [{ timestamp: "created_time", direction: "ascending" }],
    page_size: 1,
  });
  return r.results?.[0] ? brandRow(r.results[0]) : null;
}

export async function getBrand(env: NotionEnv, id: string): Promise<BrandRow> {
  return brandRow(await notion(env, `/pages/${id}`, undefined, "GET"));
}

export async function createBrand(env: NotionEnv, b: { name: string; key: string; website: string; esp: string }): Promise<BrandRow> {
  const pg = await notion(env, "/pages", {
    parent: { type: "data_source_id", data_source_id: env.NOTION_BRANDS_DS },
    icon: { type: "emoji", emoji: "🏷️" },
    properties: {
      Name: { title: rt(b.name) },
      Domain: { rich_text: rt(b.key) },
      ...(b.website ? { Website: { url: b.website } } : {}),
      ...(b.esp ? { ESP: { select: { name: b.esp } } } : {}),
    },
  });
  return brandRow(pg);
}

/** Fill a brand's empty fields from the first breakdown (never overwrites what's there). */
export async function fillBrand(env: NotionEnv, brand: BrandRow, f: { name?: string; category?: string; whatTheySell?: string; esp?: string }, renameFrom?: string) {
  const props: Record<string, unknown> = {};
  if (f.category && !brand.category) props.Category = { select: { name: f.category } };
  if (f.whatTheySell && !brand.whatTheySell) props["What they sell"] = { rich_text: rt(f.whatTheySell.slice(0, 1900)) };
  if (f.esp && f.esp !== "Unknown" && (!brand.esp || brand.esp === "Unknown")) props.ESP = { select: { name: f.esp } };
  // Swap our display-name guess for Claude's cleaner brand name, once, if nobody renamed it since.
  if (f.name && renameFrom !== undefined && brand.name === renameFrom && f.name !== brand.name) props.Name = { title: rt(f.name) };
  if (Object.keys(props).length) await notion(env, `/pages/${brand.id}`, { properties: props }, "PATCH");
}

export interface EmailRow extends Ref {
  received: string;
  subject: string;
  type: string;
  stage: string;
  pipeline: string;
  html: string;
  day: number | null;
  num: number | null;
  gap: number | null;
}

/** Every email of a brand, oldest first. */
export async function brandEmails(env: NotionEnv, brandId: string, limit = 500): Promise<EmailRow[]> {
  const out: EmailRow[] = [];
  let cursor: string | undefined;
  do {
    const r = await notion(env, `/data_sources/${env.NOTION_EMAILS_DS}/query`, {
      filter: { property: "Brand", relation: { contains: brandId } },
      sorts: [{ property: "Received", direction: "ascending" }],
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    for (const pg of r.results ?? []) {
      const p = pg.properties ?? {};
      out.push({
        id: pg.id,
        url: pg.url,
        received: p.Received?.date?.start ?? pg.created_time,
        subject: plain(p.Subject?.title),
        type: p["Email type"]?.select?.name ?? "",
        stage: p["Journey stage"]?.select?.name ?? "",
        pipeline: p.Pipeline?.select?.name ?? "",
        html: p.HTML?.url ?? "",
        day: typeof p["Day #"]?.number === "number" ? p["Day #"].number : null,
        num: typeof p["Brand email #"]?.number === "number" ? p["Brand email #"].number : null,
        gap: typeof p["Gap (hrs)"]?.number === "number" ? p["Gap (hrs)"].number : null,
      });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < limit);
  return out;
}

/**
 * Write Day # (days since sign-up or the first email, in the brand's time zone), Brand email # and Gap (hrs) onto every
 * email of the brand, so out-of-order arrivals, backfills and a newly set sign-up date self-correct.
 * Only emails whose numbers changed are patched. Returns how many changed.
 */
export async function applyNumbers(env: NotionEnv, current: EmailRow[], c: Cadence): Promise<number> {
  const byId = new Map(current.map((r) => [r.id, r]));
  let changed = 0;
  for (const r of c.rows) {
    const was = byId.get(r.id);
    const gap = r.gapHours === null ? null : Math.round(r.gapHours * 10) / 10;
    if (was && was.day === r.day && was.num === r.num && was.gap === gap) continue;
    await notion(env, `/pages/${r.id}`, { properties: { "Day #": { number: r.day }, "Brand email #": { number: r.num }, "Gap (hrs)": { number: gap } } }, "PATCH");
    changed++;
  }
  return changed;
}

export const FUNNEL_HEADING = "📈 Email funnel";
const FUNNEL_NOTE = "Auto-updated after every email from this brand.";

/** The funnel section for a brand page: summary callout + one table row per email, in order. */
export function funnelBlocks(c: Cadence): any[] {
  const head = ["#", "Day", "Sent", "Gap", "Stage", "Type", "Subject", "HTML"];
  const cell = (t: string, o: { link?: string; bold?: boolean } = {}) => rt(t || " ", o).slice(0, 1);
  const rows = c.rows.slice(0, 99).map((r) =>
    block("table_row", {
      cells: [
        cell(String(r.num)),
        cell(`D${r.day}`, { bold: true }),
        cell(sentLabel(r.received)),
        cell(gapLabel(r.gapHours)),
        cell(r.stage || (r.pipeline.includes("Opt-in") ? "Opt-in" : "")),
        cell(r.type || r.pipeline.replace(/^\S+\s/, "")),
        cell(r.subject.slice(0, 200), { link: r.url }),
        r.html ? cell("code", { link: r.html }) : cell(""),
      ],
    }),
  );
  const out: any[] = [
    callout(rt(c.summary.join("\n")), "📈", "blue_background"),
    block("table", { table_width: head.length, has_column_header: true, has_row_header: false, children: [block("table_row", { cells: head.map((h) => cell(h, { bold: true })) }), ...rows] }),
  ];
  const more = c.rows.length > 99 ? ` Showing the first 99 of ${c.rows.length}; the rest are in the Emails database.` : "";
  out.push(para(rt(`${FUNNEL_NOTE}${more}`, { italic: true, color: "gray" })));
  return out;
}

async function pageChildren(env: NotionEnv, id: string): Promise<any[]> {
  const out: any[] = [];
  let cursor: string | undefined;
  do {
    const r = await notion(env, `/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${cursor}` : ""}`, undefined, "GET");
    out.push(...(r.results ?? []));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < 500);
  return out;
}

/**
 * Brand cadence columns + the "📈 Email funnel" section on the brand page. Only blocks this code
 * made (the 📈 callout, the table, the grey note) are replaced; anything you write there stays.
 */
export async function writeFunnel(env: NotionEnv, brandId: string, c: Cadence): Promise<void> {
  await notion(env, `/pages/${brandId}`, {
    properties: {
      "Welcome series": { rich_text: rt(c.welcomeText) },
      "Emails / week": { number: c.emailsPerWeek },
      "Campaigns / week": { number: c.campaignsPerWeek },
      "Median gap (days)": { number: c.medianGapDays },
      "Usual send time": { rich_text: rt(c.usualSend) },
    },
  }, "PATCH");

  const kids = await pageChildren(env, brandId);
  const h = kids.findIndex((b) => b.type === "heading_2" && plain(b.heading_2?.rich_text).startsWith(FUNNEL_HEADING));
  const blocks = funnelBlocks(c);
  if (h < 0) {
    await notion(env, `/blocks/${brandId}/children`, { children: [h2(FUNNEL_HEADING), ...blocks] }, "PATCH");
    return;
  }
  for (let j = h + 1; j < kids.length && !["heading_1", "heading_2"].includes(kids[j].type); j++) {
    const b = kids[j];
    const ours =
      b.type === "table" ||
      (b.type === "callout" && b.callout?.icon?.emoji === "📈") ||
      (b.type === "paragraph" && plain(b.paragraph?.rich_text).startsWith(FUNNEL_NOTE));
    if (ours) await notion(env, `/blocks/${b.id}`, undefined, "DELETE");
  }
  await notion(env, `/blocks/${brandId}/children`, { children: blocks, after: kids[h].id }, "PATCH");
}

/** Every brand row (for /refresh). */
export async function allBrands(env: NotionEnv, limit = 2000): Promise<BrandRow[]> {
  const out: BrandRow[] = [];
  let cursor: string | undefined;
  do {
    const r = await notion(env, `/data_sources/${env.NOTION_BRANDS_DS}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...(r.results ?? []).map(brandRow));
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor && out.length < limit);
  return out;
}

// ---------- uploads ----------

/** Upload bytes to Notion (single part; screenshots are kept under the 5 MB free-plan limit). */
export async function uploadBytes(env: NotionEnv, bytes: ArrayBuffer, filename: string, contentType: string): Promise<string> {
  const up = await notion(env, "/file_uploads", { mode: "single_part", filename, content_type: contentType });
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: contentType }), filename);
  const res = await fetch(`${API}/file_uploads/${up.id}/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": VERSION },
    body: form,
  });
  if (!res.ok) throw new Error(`Notion upload send ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return up.id;
}

// ---------- the email page ----------

export type Pipeline = "✅ Analysed" | "🖼️ Text only" | "🔁 Resend" | "🔗 Opt-in" | "🚫 Skipped" | "⚠️ Failed";

export interface PageLinks {
  view: string;
  gmail: string;
  /** The email's HTML source (signed). */
  html: string;
}

export interface EmailPageInput {
  gmailId: string;
  meta: ParsedEmail;
  receivedAt: string;
  brandId: string | null;
  pipeline: Pipeline;
  links: PageLinks;
  breakdown?: Breakdown | null;
  aiCost?: number;
  fullUploadId?: string | null;
  heroUploadId?: string | null;
  /** The email's .html file, attached to the page. */
  htmlUploadId?: string | null;
  /** Light pages (resend / opt-in / failed): what to say instead of a breakdown. */
  note?: RT[];
  noteEmoji?: string;
  extraBlocks?: any[];
}

function properties(i: EmailPageInput): Record<string, unknown> {
  const m = i.meta;
  const b = i.breakdown;
  const p: Record<string, unknown> = {
    Subject: { title: rt(m.subject.slice(0, 1900)) },
    Received: { date: { start: localWallTime(i.receivedAt), time_zone: BRAND.timeZone } },
    From: { rich_text: rt(`${m.fromName ? `${m.fromName} ` : ""}<${m.fromAddress}>`.slice(0, 1900)) },
    "Preview text": { rich_text: rt((b?.preview_text || m.preheader || "").slice(0, 1900)) },
    ESP: { select: { name: m.esp || "Unknown" } },
    Pipeline: { select: { name: i.pipeline } },
    "Gmail ID": { rich_text: rt(i.gmailId) },
    ...(i.links.view ? { "View email": { url: i.links.view } } : {}),
    ...(i.links.html ? { HTML: { url: i.links.html } } : {}),
    ...(i.links.gmail ? { Gmail: { url: i.links.gmail } } : {}),
    ...(i.brandId ? { Brand: { relation: [{ id: i.brandId }] } } : {}),
    ...(typeof i.aiCost === "number" && i.aiCost > 0 ? { "AI cost": { number: Math.round(i.aiCost * 10000) / 10000 } } : {}),
  };
  if (!b && i.pipeline === "🔗 Opt-in")
    Object.assign(p, { "Email type": { select: { name: "Opt-in confirmation" } }, "Journey stage": { select: { name: "Confirmation / Transactional" } } });
  if (b) {
    Object.assign(p, {
      "Email type": { select: { name: b.email_type } },
      "Journey stage": { select: { name: b.journey_stage } },
      Tactics: { multi_select: b.tactics.slice(0, 20).map((name) => ({ name })) },
      "Offer type": { select: { name: b.offer_type } },
      Offer: { rich_text: rt(b.offer.slice(0, 1900)) },
      "Discount %": { number: typeof b.discount_percent === "number" ? Math.round(b.discount_percent * 100) / 10000 : null },
      Angle: { rich_text: rt(b.angle.slice(0, 1900)) },
      "Why it works": { rich_text: rt(b.summary.slice(0, 1900)) },
      CTA: { rich_text: rt(b.primary_cta.slice(0, 1900)) },
      Format: { select: { name: b.format } },
      Length: { select: { name: b.length } },
      Category: { select: { name: b.brand_category } },
    });
  }
  return p;
}

function glanceBlocks(i: EmailPageInput): any[] {
  const m = i.meta;
  const b = i.breakdown;
  const out = [
    kv("Subject", m.subject),
    kv("Preview", b?.preview_text || m.preheader),
    kv("From", `${m.fromName} <${m.fromAddress}>`),
    kv("Received", prettyTime(i.receivedAt)),
  ];
  if (b) out.push(kv("Offer", b.offer || "None"), kv("Main CTA", b.primary_cta));
  out.push(kv("Sent with", m.esp));
  return out;
}

/** The full breakdown body: summary, screenshot beside the analysis, template, swipe lines, transcript. */
export function breakdownBlocks(i: EmailPageInput): any[] {
  const b = i.breakdown!;
  const m = i.meta;
  const shot = i.fullUploadId
    ? block("image", { type: "file_upload", file_upload: { id: i.fullUploadId }, caption: [...rt("Full email · "), ...rt("open the original", { link: i.links.view })] })
    : callout(rt("No screenshot (the email could not be rendered). Open the original from the View email link."), "🖼️", "yellow_background");

  const analysis: any[] = [
    h3("At a glance"),
    ...glanceBlocks(i),
    h3("Subject line"),
    para([...rt("Formula: ", { bold: true }), ...rt(b.subject_line.formula)]),
    para(b.subject_line.why),
    h3("Hook"),
    para(b.hook),
    h3("Structure"),
    ...b.structure.slice(0, 20).map((s) => numbered([...rt(`${s.section}: `, { bold: true }), ...rt(s.content), ...rt(s.job ? ` (job: ${s.job})` : "", { italic: true })])),
    h3("Persuasion levers"),
    ...b.persuasion.slice(0, 12).map((p) => bullet([...rt(`${p.lever}: `, { bold: true }), ...rt(p.how), ...(p.quote ? rt(` "${p.quote}"`, { italic: true }) : [])])),
    h3("Why it works"),
    ...b.why_it_works.slice(0, 8).map((w) => bullet(w)),
    ...(b.weak_spots.length ? [h3("Weak spots"), ...b.weak_spots.slice(0, 5).map((w) => bullet(w))] : []),
    h3("Design"),
    para(b.design_notes),
  ].slice(0, 100);

  const t = b.template;
  const out: any[] = [
    callout([...rt(b.angle, { bold: true }), ...rt(`\n${b.summary}`)], "💡", "blue_background"),
    block("column_list", { children: [block("column", { children: [shot] }), block("column", { children: analysis })] }),
    divider(),
    h2(`🧩 Template: ${t.name}`),
    para([...rt("Use when: ", { bold: true }), ...rt(t.use_when)]),
    h3("Subject line formulas"),
    ...t.subject_formulas.slice(0, 6).map((f) => bullet(f)),
    h3("Block by block"),
    ...t.skeleton.slice(0, 20).map((k) => numbered([...rt(`${k.block.replace(/[.:\s]+$/, "")}: `, { bold: true }), ...rt(k.instructions), ...(k.example ? rt(`\nE.g. ${k.example}`, { italic: true, color: "gray" }) : [])])),
  ];
  if (b.swipe_lines.length) out.push(h2("✂️ Lines worth swiping"), ...b.swipe_lines.slice(0, 8).map((l) => quote(l)));
  out.push(callout([...rt(`${BRAND.name} version\n`, { bold: true }), ...rt(b.our_version)], "🧪", "green_background"));
  out.push(toggle("📝 Full transcript", paragraphs(b.transcript).slice(0, 100)));
  out.push(toggle("🧱 HTML source", htmlBlocks(i)));
  out.push(toggle("📨 Email details", detailBlocks(i)));
  return out;
}

/** The email's code: the .html file itself plus view-source / download links. */
function htmlBlocks(i: EmailPageInput): any[] {
  const out: any[] = [];
  if (i.htmlUploadId)
    out.push(block("file", { type: "file_upload", file_upload: { id: i.htmlUploadId }, caption: rt("The email exactly as it arrived (open in a browser or a code editor).") }));
  if (i.links.html)
    out.push(
      para([
        ...rt("View the source", { link: i.links.html }), ...rt(" · "),
        ...rt("download the .html", { link: `${i.links.html}&download=1&name=${encodeURIComponent(slugName(i))}` }), ...rt(" · "),
        ...rt("see it rendered", { link: i.links.view }),
      ]),
    );
  out.push(para(rt("The same file sits in the local swipe library, grouped by brand: run `npm run library` in the kit's folder.", { italic: true, color: "gray" })));
  return out;
}

const slugName = (i: EmailPageInput) =>
  `${i.meta.brandGuess}-${i.meta.subject}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || i.gmailId;

function detailBlocks(i: EmailPageInput): any[] {
  const m = i.meta;
  return [
    kv("From", `${m.fromName} <${m.fromAddress}>`),
    ...(m.replyTo ? [kv("Reply-to", m.replyTo)] : []),
    kv("Brand key", m.brandKey),
    kv("Sent with", m.esp),
    kv("Unsubscribe header", m.listUnsubscribe ? "yes" : "no"),
    kv("Size", `${m.words} words of live text, ${m.images} images, ${m.links} links`),
    kv("Message-ID", m.messageId),
    kv("Gmail message", i.gmailId),
    ...(i.links.view ? [kv("Original", "open the email as it was sent", i.links.view)] : []),
    ...(i.links.html ? [kv("HTML source", "view the code", i.links.html)] : []),
    ...(i.links.gmail ? [kv("Gmail", "open in the swipe inbox", i.links.gmail)] : []),
  ];
}

/** Light page body for resends, opt-ins, skipped and failed emails. */
export function lightBlocks(i: EmailPageInput): any[] {
  const out: any[] = [];
  if (i.note) out.push(callout(i.note, i.noteEmoji ?? "ℹ️", "gray_background"));
  if (i.extraBlocks) out.push(...i.extraBlocks);
  if (i.fullUploadId) out.push(block("image", { type: "file_upload", file_upload: { id: i.fullUploadId }, caption: rt("Full email") }));
  out.push(h3("At a glance"), ...glanceBlocks(i), toggle("📨 Email details", detailBlocks(i)));
  return out;
}

export async function createEmailPage(env: NotionEnv, i: EmailPageInput): Promise<Ref> {
  const children = i.breakdown ? breakdownBlocks(i) : lightBlocks(i);
  const pg = await notion(env, "/pages", {
    parent: { type: "data_source_id", data_source_id: env.NOTION_EMAILS_DS },
    icon: { type: "emoji", emoji: i.pipeline === "✅ Analysed" || i.pipeline === "🖼️ Text only" ? "✉️" : i.pipeline.split(" ")[0] },
    ...(i.heroUploadId ? { cover: { type: "file_upload", file_upload: { id: i.heroUploadId } } } : {}),
    properties: properties(i),
    children: children.slice(0, 100),
  });
  if (children.length > 100) {
    for (let k = 100; k < children.length; k += 100)
      await notion(env, `/blocks/${pg.id}/children`, { children: children.slice(k, k + 100) }, "PATCH");
  }
  return { id: pg.id, url: pg.url };
}

export { rt as richText };
export type { RT };
