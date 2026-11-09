// Quick offline checks: parse sample .eml files and the text helpers. Usage: npm test -- <dir of .eml>
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { breakdownSchema, buildBreakdownRequest } from "../src/breakdown";
import { computeCadence, gapLabel } from "../src/cadence";
import { parseEmail } from "../src/mime";
import { BREAKDOWN, loadBrand, loadBreakdown } from "../src/settings";
import { brandKeyFor, confirmLinks, daysBetween, htmlToText, localWallTime, preheaderFrom, rootDomain } from "../src/text";
import { readFileSync as readText } from "node:fs";

let fails = 0;
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};

eq("rootDomain co.nz", rootDomain("mail.example.co.nz"), "example.co.nz");
eq("rootDomain com", rootDomain("email.gymshark.com"), "gymshark.com");
eq("rootDomain com.au", rootDomain("news.e.brand.com.au"), "brand.com.au");
eq("brandKey own domain", brandKeyFor("hello@e.allbirds.com", "Allbirds").key, "allbirds.com");
eq("brandKey shared sender", brandKeyFor("brand@klaviyomail.com", "Huel UK").key, "name:huel-uk");
eq("preheader hidden div", preheaderFrom(`<body><div style="display:none;max-height:0">Your 15% code is inside&nbsp;&zwnj;&nbsp;</div><h1>Hi</h1></body>`), "Your 15% code is inside");
eq("htmlToText", htmlToText(`<style>.a{}</style><p>Hello&nbsp;<b>world</b></p><img alt="50% OFF"><br>Bye`), "Hello world\n[image: 50% OFF]\nBye");
eq("confirmLinks", confirmLinks(`<a href="https://x.com/c?t=1">Yes, subscribe me</a><a href="https://x.com/u">Unsubscribe</a>`).length, 1);
eq("daysBetween across local midnight (NZ)", daysBetween("2026-11-07T10:30:00Z", "2026-11-07T11:30:00Z", "Pacific/Auckland"), 1);
eq("daysBetween same day in New York", daysBetween("2026-11-07T10:30:00Z", "2026-11-07T11:30:00Z", "America/New_York"), 0);
eq("localWallTime", localWallTime("2026-11-08T06:02:00Z", "Pacific/Auckland"), "2026-11-08T19:02:00");
eq("schema has enums", (breakdownSchema() as any).properties.email_type.enum.length > 10, true);
// Cadence: a welcome flow at D0 (opt-in + welcome), D1, D3, D6, then Tuesday/Friday campaigns.
const mk = (id: string, received: string, stage: string, type = "Promo / Sale") => ({ id, url: `https://n/${id}`, received, subject: id, type, stage, pipeline: "✅ Analysed" });
const flow = [
  mk("w1", "2026-11-02T20:00:00Z", "Welcome series", "Welcome / Intro"), // Tue 3 Nov 9am NZ
  mk("optin", "2026-11-02T19:55:00Z", "Confirmation / Transactional", "Opt-in confirmation"),
  mk("w2", "2026-11-03T20:00:00Z", "Welcome series"),
  mk("w3", "2026-11-05T20:00:00Z", "Welcome series"),
  mk("w4", "2026-11-08T20:00:00Z", "Welcome series"),
  mk("c1", "2026-11-09T20:00:00Z", "Campaign"), // Tue 10 Nov
  mk("c2", "2026-11-12T20:00:00Z", "Campaign"), // Fri 13 Nov
  mk("c3", "2026-11-16T20:00:00Z", "Campaign"), // Tue 17 Nov
  mk("c4", "2026-11-19T20:00:00Z", "Campaign"), // Fri 20 Nov
];
const NZ = "Pacific/Auckland"; // the fixtures below are NZ send times
const cad = computeCadence(flow, null, NZ);
eq("cadence order + day numbers", cad.rows.map((r) => `${r.id}:D${r.day}`), ["optin:D0", "w1:D0", "w2:D1", "w3:D3", "w4:D6", "c1:D7", "c2:D10", "c3:D14", "c4:D17"]);
eq("cadence welcome text", cad.welcomeText, "4 emails over 6 days: D0, D1, D3, D6");
eq("cadence gap of welcome #1 after opt-in", gapLabel(cad.rows[1].gapHours), "+5m");
eq("cadence gap labels", [gapLabel(26), gapLabel(84), gapLabel(null)], ["+26h", "+3.5d", "start"]);
eq("cadence usual send", cad.usualSend, "Tue & Fri · ~9 am");
eq("cadence sign-up anchor shifts days", computeCadence(flow, "2026-11-01", NZ).rows[0].day, 2);
eq("cadence ignores sign-up after first email", computeCadence(flow, "2026-11-20", NZ).anchorLabel, "first email");
console.log("  summary:", cad.summary.join(" | "));
eq("prompt has no leftover {{placeholders}}", /\{\{/.test(BREAKDOWN.prompt), false);
const example = loadBrand(readText(new URL("../brand/brand.example.md", import.meta.url), "utf8"));
const exPrompt = loadBreakdown(undefined, example).prompt;
eq("example brand flows into the prompt", exPrompt.includes("Ridgeline Coffee Co.") && exPrompt.includes("FIRSTPOUR") && exPrompt.includes("Write in US English"), true);
eq("example brand time zone", example.timeZone, "America/Denver");

const dir = process.argv[2];
if (dir) {
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".eml"))) {
    const p = await parseEmail(readFileSync(join(dir, f)));
    const req = buildBreakdownRequest({ meta: p, receivedAt: p.headerDate, dayNumber: 0, emailNumber: 1, gap: "start", history: [], text: p.text, tiles: [] });
    console.log(`\n${f}: ${p.subject} | ${p.fromName} <${p.fromAddress}> | key=${p.brandKey} esp=${p.esp} words=${p.words} imgs=${p.images} letters=${p.textLetters} hash=${p.textHash}`);
    console.log(`  preheader: ${JSON.stringify(p.preheader)}`);
    console.log(`  text: ${JSON.stringify(p.text.slice(0, 220))}`);
    console.log(`  request: ${req.messages[0].content.length} content blocks, system ${req.system[0].text.length} chars`);
  }
}
if (fails) {
  console.log(`\n${fails} failed`);
  process.exit(1);
}
