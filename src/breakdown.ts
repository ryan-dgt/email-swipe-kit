// The breakdown request (screenshots + text + context -> JSON) and its schema.
import type { AgentRequest, SlimMessage } from "./claude";
import { systemBlock } from "./claude";
import type { ParsedEmail } from "./mime";
import { BRAND, BREAKDOWN, SETTINGS, type AgentCfg, type Settings } from "./settings";
import { prettyTime } from "./text";

export interface HistoryItem {
  day: number | null;
  /** Time since the brand's previous email ("+26h", "+3.5d", "start"). */
  gap: string;
  received: string;
  subject: string;
  type: string;
  stage: string;
}

export interface Breakdown {
  is_brand_marketing: boolean;
  brand_name: string;
  brand_category: string;
  what_they_sell: string;
  email_type: string;
  journey_stage: string;
  tactics: string[];
  offer_type: string;
  offer: string;
  discount_percent: number | null;
  preview_text: string;
  primary_cta: string;
  format: string;
  length: string;
  angle: string;
  summary: string;
  subject_line: { formula: string; why: string };
  hook: string;
  structure: { section: string; content: string; job: string }[];
  persuasion: { lever: string; how: string; quote: string }[];
  why_it_works: string[];
  weak_spots: string[];
  design_notes: string;
  template: {
    name: string;
    use_when: string;
    subject_formulas: string[];
    skeleton: { block: string; instructions: string; example: string }[];
  };
  swipe_lines: string[];
  /** How the brand this kit is set up for (brand/brand.md) could use the email. */
  our_version: string;
  transcript: string;
}

const str = { type: "string" };
const strs = { type: "array", items: str };
const obj = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });

export function breakdownSchema(s: Settings = SETTINGS): Record<string, unknown> {
  return obj({
    is_brand_marketing: { type: "boolean" },
    brand_name: str,
    brand_category: { type: "string", enum: s.categories },
    what_they_sell: str,
    email_type: { type: "string", enum: s.emailTypes },
    journey_stage: { type: "string", enum: s.journeyStages },
    tactics: { type: "array", items: { type: "string", enum: s.tactics } },
    offer_type: { type: "string", enum: s.offerTypes },
    offer: str,
    discount_percent: { anyOf: [{ type: "number" }, { type: "null" }] },
    preview_text: str,
    primary_cta: str,
    format: { type: "string", enum: s.formats },
    length: { type: "string", enum: s.lengths },
    angle: str,
    summary: str,
    subject_line: obj({ formula: str, why: str }),
    hook: str,
    structure: { type: "array", items: obj({ section: str, content: str, job: str }) },
    persuasion: { type: "array", items: obj({ lever: str, how: str, quote: str }) },
    why_it_works: strs,
    weak_spots: strs,
    design_notes: str,
    template: obj({
      name: str,
      use_when: str,
      subject_formulas: strs,
      skeleton: { type: "array", items: obj({ block: str, instructions: str, example: str }) },
    }),
    swipe_lines: strs,
    our_version: str,
    transcript: str,
  });
}

export interface BreakdownInput {
  meta: ParsedEmail;
  receivedAt: string;
  dayNumber: number;
  emailNumber: number;
  /** Time since the brand's previous email. */
  gap: string;
  history: HistoryItem[];
  text: string;
  tiles: string[]; // base64 jpegs, top to bottom
}

export function buildBreakdownRequest(input: BreakdownInput, cfg: AgentCfg = BREAKDOWN): AgentRequest {
  const m = input.meta;
  const metaLines = [
    `From: ${m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress}`,
    `Subject: ${m.subject}`,
    `Preview text (guessed from hidden HTML, may be empty): ${m.preheader || "(none found)"}`,
    `Received: ${prettyTime(input.receivedAt)} (${BRAND.timeZone} time)`,
    `Sent with: ${m.esp}`,
    `Sequence: day ${input.dayNumber} since sign-up (or this brand's first email to the inbox); email #${input.emailNumber} from this brand; ${input.gap === "start" ? "the first email from this brand" : `${input.gap.replace("+", "")} after the brand's previous email`}`,
    `Size: ${m.words} words of live text, ${m.images} images, ${m.links} links`,
  ];
  const hist = input.history.length
    ? input.history.map((h) => `- day ${h.day ?? "?"} (${h.gap}) · ${h.subject}${h.type ? ` · ${h.type}` : ""}${h.stage ? ` · ${h.stage}` : ""}`).join("\n")
    : "(none: this is the first email from this brand)";

  const content: any[] = [
    { type: "text", text: `<email_meta>\n${metaLines.join("\n")}\n</email_meta>\n\n<brand_history>\n${hist}\n</brand_history>` },
  ];
  input.tiles.forEach((data, i) => {
    content.push({ type: "text", text: `Screenshot part ${i + 1} of ${input.tiles.length}${i === 0 ? " (top of the email)" : ""}:` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
  });
  if (!input.tiles.length) content.push({ type: "text", text: "(No screenshot could be rendered for this email: work from the text.)" });
  const text = input.text.length > cfg.max_text_chars ? `${input.text.slice(0, cfg.max_text_chars)}\n[… text cut at ${cfg.max_text_chars} characters]` : input.text;
  content.push({ type: "text", text: `<email_text>\n${text || "(no live text)"}\n</email_text>\n\nBreak this email down and return the JSON.` });

  return {
    model: cfg.model,
    max_tokens: cfg.max_tokens,
    system: systemBlock(cfg.prompt),
    output_config: { effort: cfg.effort, format: { type: "json_schema", schema: breakdownSchema() } },
    messages: [{ role: "user", content }],
  };
}

const noDash = (s: string) => (s ?? "").replace(/\s*—\s*/g, ", ").replace(/,\s*,/g, ",");

/** The JSON out of a response (null if it isn't there or doesn't parse). */
export function parseBreakdown(m: SlimMessage): Breakdown | null {
  const text = m.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  if (!text.trim()) return null;
  let b: Breakdown;
  try {
    b = JSON.parse(text);
  } catch {
    const j = text.match(/\{[\s\S]*\}/);
    if (!j) return null;
    try {
      b = JSON.parse(j[0]);
    } catch {
      return null;
    }
  }
  if (!b || typeof b !== "object" || !b.email_type) return null;
  // Optional house style (brand/brand.md strip_em_dashes): only our own copy; quotes from the sending brand stay verbatim.
  const own = BRAND.stripEmDashes ? noDash : (x: string) => x ?? "";
  b.our_version = own(b.our_version);
  b.template.skeleton = (b.template?.skeleton ?? []).map((k) => ({ ...k, example: own(k.example) }));
  b.template.subject_formulas = (b.template?.subject_formulas ?? []).map(own);
  b.tactics = [...new Set(b.tactics ?? [])];
  return b;
}
