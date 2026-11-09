// Mirror the swipe file to a local, coding-ready library grouped by brand:
//
//   swipe-library/                             (in this folder by default; --out to put it elsewhere)
//     INDEX.md          every brand + every email by type and journey stage, with links
//     index.json        the same as data (one entry per email, with its folder)
//     <brand domain>/
//       brand.md        what they sell, cadence, welcome series, the funnel in order
//       2026-11-09_0902_welcome-to-the-crew/
//         email.html    the email's HTML exactly as it arrived  <- the code to learn from
//         screenshot.jpg
//         breakdown.md  why it works, structure, template, swipe lines, design notes
//         meta.json     Notion fields + links
//
//   node scripts/pull-library.mjs                 new + changed emails only
//   node scripts/pull-library.mjs --force         re-download everything
//   node scripts/pull-library.mjs --brand gymshark.com
//   node scripts/pull-library.mjs --out ~/somewhere --prune   (--prune removes folders whose email is gone from Notion)
//
// Reads NOTION_TOKEN + INGEST_KEY from ./.env and PUBLIC_URL from wrangler.jsonc. Read-only on Notion.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(join(here, ".env"), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split("=")[0], l.slice(l.indexOf("=") + 1).trim()]),
);
const wrangler = readFileSync(join(here, "wrangler.jsonc"), "utf8");
const pick = (k) => wrangler.match(new RegExp(`"${k}"\\s*:\\s*"([^"]+)"`))?.[1];
const PUBLIC_URL = pick("PUBLIC_URL").replace(/\/$/, "");
const EMAILS_DS = pick("NOTION_EMAILS_DS");
const BRANDS_DS = pick("NOTION_BRANDS_DS");

const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const OUT = resolve(arg("--out")?.replace(/^~/, process.env.HOME) ?? join(here, "swipe-library"));

// Brand name + time zone from brand/brand.md (same file the worker uses).
const brandHead = readFileSync(join(here, "brand/brand.md"), "utf8").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
const head = (k, d) => brandHead.match(new RegExp(`^${k}:\\s*"?([^"#\\n]*?)"?\\s*(#.*)?$`, "m"))?.[1]?.trim() || d;
const TZ = head("time_zone", "UTC");
const OUR = /^\[FILL IN/.test(head("brand_name", "")) ? "Our" : head("brand_name", "Our");
const FORCE = args.includes("--force");
const PRUNE = args.includes("--prune");
const ONLY_BRAND = arg("--brand");

// ---------- Notion (read-only) ----------

async function notion(path, body) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://api.notion.com/v1${path}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429 && attempt < 5) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    const json = await res.json();
    if (!res.ok) throw new Error(`Notion ${res.status} ${path}: ${JSON.stringify(json).slice(0, 300)}`);
    return json;
  }
}

async function queryAll(ds, extra = {}) {
  const out = [];
  let cursor;
  do {
    const r = await notion(`/data_sources/${ds}/query`, { page_size: 100, ...extra, ...(cursor ? { start_cursor: cursor } : {}) });
    out.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return out;
}

const plain = (a = []) => (a ?? []).map((t) => t.plain_text ?? "").join("");
const prop = (p, k) => {
  const v = p[k];
  if (!v) return null;
  switch (v.type) {
    case "title": return plain(v.title);
    case "rich_text": return plain(v.rich_text);
    case "select": return v.select?.name ?? null;
    case "multi_select": return v.multi_select.map((o) => o.name);
    case "number": return v.number;
    case "checkbox": return v.checkbox;
    case "url": return v.url;
    case "date": return v.date?.start ?? null;
    case "relation": return v.relation.map((r) => r.id);
    case "rollup": return v.rollup?.number ?? v.rollup?.date?.start ?? null;
    case "formula": return v.formula?.string ?? v.formula?.number ?? null;
    default: return null;
  }
};

// ---------- worker files ----------

async function file(gmailId, name) {
  const res = await fetch(`${PUBLIC_URL}/file/${gmailId}/${name}`, { headers: { Authorization: `Bearer ${env.INGEST_KEY}` } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`worker ${res.status} for ${gmailId}/${name}`);
  return Buffer.from(await res.arrayBuffer());
}

// ---------- formatting ----------

const slug = (s, n = 60) => (s ?? "").toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_-]+/g, "-").slice(0, n).replace(/-$/, "") || "email";
const dirFor = (key) => (key || "unknown-brand").replace(/^name:/, "name-").replace(/[^\w.-]+/g, "-");
const tzParts = (iso) =>
  Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
const stamp = (iso) => { const p = tzParts(iso); return `${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}`; };
const pretty = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour12: true, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
const gapLabel = (h) => (h === null || h === undefined ? "start" : h < 1 ? `+${Math.max(1, Math.round(h * 60))}m` : h < 48 ? `+${Math.round(h)}h` : `+${Math.round((h / 24) * 10) / 10}d`);
const cellSafe = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");
const link = (from, to) => encodeURI(relative(from, to).split("\\").join("/"));

function breakdownMd(e, b, hasShot) {
  const L = [];
  L.push(`# ${e.subject}`, "");
  L.push(`**${e.brandName}** · ${pretty(e.received)} · Day ${e.day ?? "?"} · email #${e.num ?? "?"} from this brand (${gapLabel(e.gap)})`, "");
  L.push(`- **Type:** ${e.type ?? "?"} · **Stage:** ${e.stage ?? "?"} · **Format:** ${e.format ?? "?"} · **Length:** ${e.length ?? "?"}`);
  L.push(`- **Preview text:** ${e.preview || "(none)"}`);
  if (e.offer || (e.offerType && e.offerType !== "None")) L.push(`- **Offer:** ${e.offer || e.offerType}`);
  if (e.cta) L.push(`- **Main CTA:** ${e.cta}`);
  if (e.tactics?.length) L.push(`- **Tactics:** ${e.tactics.join(", ")}`);
  L.push(`- **Files:** [email.html](email.html) (the code)${hasShot ? " · [screenshot.jpg](screenshot.jpg)" : ""} · [Notion page](${e.notion})`, "");
  if (!b) {
    L.push(`_No breakdown (${e.pipeline ?? "not analysed"})._`);
    return L.join("\n") + "\n";
  }
  L.push(`## Angle`, b.angle, "", b.summary, "");
  L.push(`## Subject line`, `**Formula:** ${b.subject_line?.formula ?? ""}`, "", b.subject_line?.why ?? "", "");
  L.push(`## Hook`, b.hook, "");
  L.push(`## Structure (top to bottom)`);
  (b.structure ?? []).forEach((s, i) => L.push(`${i + 1}. **${s.section}:** ${s.content}${s.job ? ` _(job: ${s.job})_` : ""}`));
  L.push("", `## Design notes`, b.design_notes, "");
  L.push(`## Persuasion levers`);
  (b.persuasion ?? []).forEach((p) => L.push(`- **${p.lever}:** ${p.how}${p.quote ? ` _"${p.quote}"_` : ""}`));
  L.push("", `## Why it works`, ...(b.why_it_works ?? []).map((w) => `- ${w}`));
  if (b.weak_spots?.length) L.push("", `## Weak spots`, ...b.weak_spots.map((w) => `- ${w}`));
  const t = b.template ?? {};
  L.push("", `## Template: ${t.name ?? ""}`, `**Use when:** ${t.use_when ?? ""}`, "", `**Subject formulas:**`, ...(t.subject_formulas ?? []).map((f) => `- ${f}`), "", `**Block by block:**`);
  (t.skeleton ?? []).forEach((k, i) => L.push(`${i + 1}. **${(k.block ?? "").replace(/[.:\s]+$/, "")}:** ${k.instructions}${k.example ? `\n   _E.g. ${k.example}_` : ""}`));
  if (b.swipe_lines?.length) L.push("", `## Lines worth swiping`, ...b.swipe_lines.map((l) => `> ${l}\n`));
  L.push("", `## ${OUR} version`, b.our_version, "", `## Transcript`, "", b.transcript ?? "");
  return L.join("\n") + "\n";
}

// ---------- main ----------

const brands = new Map(
  (await queryAll(BRANDS_DS)).map((pg) => {
    const p = pg.properties;
    return [pg.id, {
      id: pg.id, url: pg.url, name: prop(p, "Name"), key: prop(p, "Domain"), category: prop(p, "Category"), sells: prop(p, "What they sell"),
      website: prop(p, "Website"), esp: prop(p, "ESP"), signedUp: prop(p, "Signed up"), welcome: prop(p, "Welcome series"),
      perWeek: prop(p, "Emails / week"), campaignsPerWeek: prop(p, "Campaigns / week"), medianGap: prop(p, "Median gap (days)"), usual: prop(p, "Usual send time"),
    }];
  }),
);
const pages = await queryAll(EMAILS_DS, { sorts: [{ property: "Received", direction: "ascending" }] });

const emails = [];
for (const pg of pages) {
  const p = pg.properties;
  const gmailId = prop(p, "Gmail ID");
  const brand = brands.get(prop(p, "Brand")?.[0]);
  const received = prop(p, "Received");
  if (!gmailId || !received) continue;
  if (ONLY_BRAND && brand?.key !== ONLY_BRAND && brand?.name !== ONLY_BRAND) continue;
  const brandDir = join(OUT, dirFor(brand?.key));
  emails.push({
    gmailId, notion: pg.url, edited: pg.last_edited_time, brand, brandName: brand?.name ?? "Unknown brand", brandDir,
    dir: join(brandDir, `${stamp(received)}_${slug(prop(p, "Subject"))}`),
    subject: prop(p, "Subject"), received, day: prop(p, "Day #"), num: prop(p, "Brand email #"), gap: prop(p, "Gap (hrs)"),
    type: prop(p, "Email type"), stage: prop(p, "Journey stage"), tactics: prop(p, "Tactics"), offerType: prop(p, "Offer type"), offer: prop(p, "Offer"),
    angle: prop(p, "Angle"), why: prop(p, "Why it works"), cta: prop(p, "CTA"), format: prop(p, "Format"), length: prop(p, "Length"),
    preview: prop(p, "Preview text"), pipeline: prop(p, "Pipeline"), swipe: prop(p, "⭐ Swipe"), view: prop(p, "View email"), html: prop(p, "HTML"),
  });
}

mkdirSync(OUT, { recursive: true });
let fetched = 0, skipped = 0, missingHtml = 0;
const queue = [...emails];
async function worker() {
  for (let e = queue.shift(); e; e = queue.shift()) {
    mkdirSync(e.dir, { recursive: true });
    const metaPath = join(e.dir, "meta.json");
    const old = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null;
    const fresh = !FORCE && old?.edited === e.edited && existsSync(join(e.dir, "email.html"));
    let breakdown = null;
    if (fresh) {
      skipped++;
      continue;
    }
    const [html, shot, bjson] = await Promise.all([file(e.gmailId, "email.html"), file(e.gmailId, "screenshot.jpg"), file(e.gmailId, "breakdown.json")]);
    if (html) writeFileSync(join(e.dir, "email.html"), html);
    else missingHtml++;
    if (shot) writeFileSync(join(e.dir, "screenshot.jpg"), shot);
    if (bjson) breakdown = JSON.parse(bjson.toString("utf8"));
    const { brand, brandDir, dir, ...rest } = e;
    writeFileSync(metaPath, JSON.stringify({ ...rest, brand: { name: brand?.name, key: brand?.key, notion: brand?.url } }, null, 2) + "\n");
    writeFileSync(join(e.dir, "breakdown.md"), breakdownMd(e, breakdown, !!shot));
    fetched++;
  }
}
await Promise.all(Array.from({ length: 4 }, worker));

// brand.md per brand: profile, cadence, and the funnel in order with links to each email folder
const byBrand = new Map();
for (const e of emails) (byBrand.get(e.brandDir) ?? byBrand.set(e.brandDir, []).get(e.brandDir)).push(e);
for (const [dir, list] of byBrand) {
  const b = list[0].brand ?? {};
  const L = [`# ${b.name ?? "Unknown brand"}`, ""];
  L.push(`- **Domain:** ${b.key ?? "?"}${b.website ? ` · ${b.website}` : ""} · **Category:** ${b.category ?? "?"} · **ESP:** ${b.esp ?? "?"}`);
  if (b.sells) L.push(`- **What they sell:** ${b.sells}`);
  if (b.signedUp) L.push(`- **Signed up:** ${b.signedUp}`);
  L.push(`- **Notion:** ${b.url ?? ""}`, "", "## Cadence");
  if (b.welcome) L.push(`- **Welcome series:** ${b.welcome}`);
  L.push(`- **Emails / week:** ${b.perWeek ?? "not enough history"} · **Campaigns / week:** ${b.campaignsPerWeek ?? "n/a"} · **Median gap:** ${b.medianGap ?? "n/a"} days`);
  if (b.usual) L.push(`- **Usually sends:** ${b.usual} (${TZ})`);
  L.push("", "## Funnel (every email in order)", "", `| # | Day | Sent (${TZ}) | Gap | Stage | Type | Subject | Code |`, "|---|---|---|---|---|---|---|---|");
  for (const e of [...list].sort((x, y) => x.received.localeCompare(y.received)))
    L.push(`| ${e.num ?? ""} | D${e.day ?? "?"} | ${pretty(e.received)} | ${gapLabel(e.gap)} | ${cellSafe(e.stage)} | ${cellSafe(e.type)} | [${cellSafe(e.subject)}](${link(dir, join(e.dir, "breakdown.md"))})${e.swipe ? " ⭐" : ""} | [html](${link(dir, join(e.dir, "email.html"))}) |`);
  writeFileSync(join(dir, "brand.md"), L.join("\n") + "\n");
}

// INDEX.md + index.json at the root (only rebuilt on a full pull, so --brand doesn't shrink them)
if (!ONLY_BRAND) {
  const L = ["# D2C email swipe library", "", `Pulled ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC from the Notion "D2C Email Swipe File". ${emails.length} emails from ${byBrand.size} brands.`, ""];
  L.push("Each email folder has `email.html` (the real code), `screenshot.jpg`, `breakdown.md` (why it works, structure, template, design notes) and `meta.json`. Each brand folder has `brand.md` (cadence + funnel). Refresh with `npm run library`.", "");
  L.push("## Brands", "", "| Brand | Category | Emails | Welcome series | Emails / week |", "|---|---|---|---|---|");
  for (const [dir, list] of [...byBrand].sort((a, b) => b[1].length - a[1].length)) {
    const b = list[0].brand ?? {};
    L.push(`| [${cellSafe(b.name)}](${link(OUT, join(dir, "brand.md"))}) | ${cellSafe(b.category)} | ${list.length} | ${cellSafe(b.welcome)} | ${b.perWeek ?? ""} |`);
  }
  const section = (title, keyOf) => {
    const groups = new Map();
    for (const e of emails) {
      const k = keyOf(e);
      if (k) (groups.get(k) ?? groups.set(k, []).get(k)).push(e);
    }
    if (!groups.size) return;
    L.push("", `## ${title}`);
    for (const [k, list] of [...groups].sort()) {
      L.push("", `### ${k} (${list.length})`);
      for (const e of list) L.push(`- ${e.swipe ? "⭐ " : ""}[${cellSafe(e.brandName)}: ${cellSafe(e.subject)}](${link(OUT, join(e.dir, "breakdown.md"))}) · [html](${link(OUT, join(e.dir, "email.html"))})`);
    }
  };
  section("⭐ Swipes", (e) => (e.swipe ? "Starred" : null));
  section("By email type", (e) => e.type);
  section("By journey stage", (e) => e.stage);
  writeFileSync(join(OUT, "INDEX.md"), L.join("\n") + "\n");
  writeFileSync(
    join(OUT, "index.json"),
    JSON.stringify(emails.map(({ brand, brandDir, dir, ...e }) => ({ ...e, brand: brand?.name, brandKey: brand?.key, folder: relative(OUT, dir) })), null, 2) + "\n",
  );
}

if (PRUNE) {
  const keep = new Set(emails.map((e) => e.dir));
  let pruned = 0;
  for (const bd of readdirSync(OUT, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    if (ONLY_BRAND && bd.name !== dirFor(ONLY_BRAND)) continue;
    for (const ed of readdirSync(join(OUT, bd.name), { withFileTypes: true }).filter((d) => d.isDirectory())) {
      const full = join(OUT, bd.name, ed.name);
      if (!keep.has(full) && existsSync(join(full, "meta.json"))) {
        rmSync(full, { recursive: true, force: true });
        pruned++;
      }
    }
  }
  console.log(`pruned ${pruned} folders no longer in Notion`);
}

console.log(`${emails.length} emails, ${byBrand.size} brands -> ${OUT}\n  downloaded ${fetched}, already up to date ${skipped}${missingHtml ? `, ${missingHtml} without stored HTML` : ""}`);
