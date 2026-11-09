// Builds the two Notion databases the worker writes to, under the hub page:
//   Brands  (one row per brand: domain, category, ESP, rollups of its emails)
//   Emails  (one row per email: type, stage, tactics, offer, breakdown in the body)
//
//   node scripts/setup-notion.mjs --parent <hub page id>     create both and write their ids into wrangler.jsonc
//   node scripts/setup-notion.mjs --sync-options              add any new options from agents/settings.json
//
// Reads NOTION_TOKEN from ./.env. Ids are saved to ./notion-ids.json.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const env = Object.fromEntries(
  readFileSync(join(here, ".env"), "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split("=")[0], l.slice(l.indexOf("=") + 1).trim()]),
);
const settings = JSON.parse(readFileSync(join(here, "agents/settings.json"), "utf8"));
const idsFile = join(here, "notion-ids.json");
const args = process.argv.slice(2);
const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);

async function notion(path, body, method = "POST") {
  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.NOTION_TOKEN}`, "Notion-Version": "2025-09-03", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${method} ${path} ${res.status}: ${JSON.stringify(json).slice(0, 600)}`);
  return json;
}

const COLORS = ["blue", "green", "orange", "purple", "pink", "yellow", "red", "brown", "gray", "default"];
const options = (names, fixed) => names.map((name, i) => ({ name, color: fixed?.[name] ?? COLORS[i % COLORS.length] }));
const select = (names, fixed) => ({ select: { options: options(names, fixed) } });
const multi = (names) => ({ multi_select: { options: options(names) } });
const text = { rich_text: {} };
const t = (s) => [{ type: "text", text: { content: s } }];

const PIPELINE = { "✅ Analysed": "green", "🖼️ Text only": "yellow", "🔁 Resend": "gray", "🔗 Opt-in": "blue", "🚫 Skipped": "default", "⚠️ Failed": "red" };
const espNames = Object.keys(settings.esps).filter((k) => !k.startsWith("_"));

function emailSelects() {
  return {
    "Email type": select(settings.emailTypes),
    "Journey stage": select(settings.journeyStages, { "Welcome series": "green", Campaign: "blue", "Abandonment flow": "orange", "Post-purchase flow": "purple", "Win-back flow": "red", "Confirmation / Transactional": "gray", Unknown: "default" }),
    Tactics: multi(settings.tactics),
    "Offer type": select(settings.offerTypes, { None: "default" }),
    Format: select(settings.formats),
    Length: select(settings.lengths),
    Category: select(settings.categories),
    ESP: select([...espNames, "Unknown"]),
    Pipeline: select(Object.keys(PIPELINE), PIPELINE),
  };
}

async function create(parent) {
  // 1. Brands
  const brands = await notion("/databases", {
    parent: { type: "page_id", page_id: parent },
    title: t("Brands"),
    icon: { type: "emoji", emoji: "🏷️" },
    is_inline: true,
    initial_data_source: {
      properties: {
        Name: { title: {} },
        Domain: text,
        Website: { url: {} },
        Category: select(settings.categories),
        ESP: select([...espNames, "Unknown"]),
        "What they sell": text,
        "Signed up": { date: {} },
        Notes: text,
        // Cadence, filled by the worker from the brand's emails (src/cadence.ts).
        "Welcome series": text,
        "Emails / week": { number: { format: "number" } },
        "Campaigns / week": { number: { format: "number" } },
        "Median gap (days)": { number: { format: "number" } },
        "Usual send time": text,
      },
    },
  });
  const brandsDs = brands.data_sources[0].id;
  console.log("Brands database", brands.id, "data source", brandsDs);

  // 2. Emails, related to Brands (two-way: Brands gets an "Emails" column)
  const emails = await notion("/databases", {
    parent: { type: "page_id", page_id: parent },
    title: t("Emails"),
    icon: { type: "emoji", emoji: "✉️" },
    is_inline: true,
    initial_data_source: {
      properties: {
        Subject: { title: {} },
        Brand: { relation: { data_source_id: brandsDs, type: "dual_property", dual_property: { synced_property_name: "Emails" } } },
        ...emailSelects(),
        Received: { date: {} },
        Angle: text,
        "Why it works": text,
        Offer: text,
        "Discount %": { number: { format: "percent" } },
        "Preview text": text,
        CTA: text,
        From: text,
        "⭐ Swipe": { checkbox: {} },
        "View email": { url: {} },
        HTML: { url: {} }, // signed link to the email's HTML source (view as code; &download=1 saves it)
        Gmail: { url: {} },
        "Gmail ID": text,
        "AI cost": { number: { format: "dollar" } },
      },
    },
  });
  const emailsDs = emails.data_sources[0].id;
  console.log("Emails database", emails.id, "data source", emailsDs);

  // 3. Brand rollups over its emails
  await notion(`/data_sources/${brandsDs}`, {
    properties: {
      "Email count": { rollup: { relation_property_name: "Emails", rollup_property_name: "Subject", function: "count" } },
      "First email": { rollup: { relation_property_name: "Emails", rollup_property_name: "Received", function: "earliest_date" } },
      "Last email": { rollup: { relation_property_name: "Emails", rollup_property_name: "Received", function: "latest_date" } },
    },
  }, "PATCH");

  // 4. Sequence formulas on each email (self-correcting, so order of arrival doesn't matter)
  const ids = { hubPage: parent, brandsDb: brands.id, brandsDs, emailsDb: emails.id, emailsDs };
  writeFileSync(idsFile, JSON.stringify(ids, null, 2) + "\n");
  await addFormulas(emailsDs);
  return ids;
}

// Notion's API (and connector) reject formulas that read through a relation ("Type error with
// formula"), so "Day #" and "Brand email #" are plain numbers the worker fills and re-numbers.
async function addFormulas(emailsDs) {
  await notion(`/data_sources/${emailsDs}`, {
    properties: {
      "Day #": { number: { format: "number" } },
      "Brand email #": { number: { format: "number" } },
      "Gap (hrs)": { number: { format: "number" } },
    },
  }, "PATCH");
  const tries = [["Weekday", 'formatDate(prop("Received"), "ddd")']];
  for (const [name, expression] of tries) {
    try {
      await notion(`/data_sources/${emailsDs}`, { properties: { [name]: { formula: { expression } } } }, "PATCH");
      console.log("  formula ok:", name);
    } catch (e) {
      console.warn("  formula FAILED:", name, String(e).slice(0, 300));
    }
  }
}

async function syncOptions() {
  if (!existsSync(idsFile)) throw new Error("no notion-ids.json: run with --parent first");
  const ids = JSON.parse(readFileSync(idsFile, "utf8"));
  const ds = await notion(`/data_sources/${ids.emailsDs}`, undefined, "GET");
  const patch = {};
  for (const [name, def] of Object.entries(emailSelects())) {
    const kind = def.select ? "select" : "multi_select";
    const have = new Set((ds.properties[name]?.[kind]?.options ?? []).map((o) => o.name));
    const add = def[kind].options.filter((o) => !have.has(o.name));
    if (add.length) patch[name] = { [kind]: { options: [...(ds.properties[name]?.[kind]?.options ?? []), ...add] } };
  }
  if (Object.keys(patch).length) await notion(`/data_sources/${ids.emailsDs}`, { properties: patch }, "PATCH");
  console.log(Object.keys(patch).length ? `updated: ${Object.keys(patch).join(", ")}` : "options already up to date");
}

if (args.includes("--sync-options")) await syncOptions();
else if (args.includes("--formulas")) await addFormulas(JSON.parse(readFileSync(idsFile, "utf8")).emailsDs);
else {
  const parent = arg("--parent");
  if (!parent) throw new Error("usage: --parent <hub page id> | --sync-options | --formulas");
  const ids = await create(parent);
  // Write the two data source ids into wrangler.jsonc vars.
  const wpath = join(here, "wrangler.jsonc");
  let w = readFileSync(wpath, "utf8");
  w = w.replace(/("NOTION_EMAILS_DS"\s*:\s*")[^"]*(")/, `$1${ids.emailsDs}$2`).replace(/("NOTION_BRANDS_DS"\s*:\s*")[^"]*(")/, `$1${ids.brandsDs}$2`);
  writeFileSync(wpath, w);
  console.log(`\nwrangler.jsonc updated: NOTION_EMAILS_DS=${ids.emailsDs}, NOTION_BRANDS_DS=${ids.brandsDs}`);
  console.log("Next: create the views listed in README (\"Notion views\"), then deploy.");
}
