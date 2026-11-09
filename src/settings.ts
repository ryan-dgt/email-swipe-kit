// Loads agents/settings.json, the brand inputs (brand/brand.md) and the breakdown agent
// (agents/breakdown.md: `key: value` settings between --- lines, then the prompt;
// {{context}}, {{brand_name}} and {{language}} come from brand/brand.md).
import breakdownMd from "../agents/breakdown.md";
import settingsJson from "../agents/settings.json";
import brandMd from "../brand/brand.md";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
type Val = string | number | boolean;

export interface ModelPrice {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

export interface RenderCfg {
  width: number;
  deviceScaleFactor: number;
  longPageDeviceScaleFactor: number;
  longPageAboveCssPx: number;
  maxCssHeight: number;
  jpegQuality: number;
  heroCssHeight: number;
  tileCssHeight: number;
  tilePixelRatio: number;
  maxTiles: number;
  waitMs: number;
}

export interface Settings {
  batch: { enabled: boolean; pollSeconds: number[]; repeatLastPollUntilHours: number };
  promptCache: { enabled: boolean };
  render: RenderCfg;
  skip: { senderDomains: string[]; confirmSubject: string };
  resend: { windowDays: number };
  emailTypes: string[];
  journeyStages: string[];
  tactics: string[];
  offerTypes: string[];
  categories: string[];
  formats: string[];
  lengths: string[];
  esps: Record<string, string[] | string>;
  pricing: Record<string, ModelPrice | number> & { batchDiscount: number };
}

export const SETTINGS = settingsJson as unknown as Settings;

/** ESP name -> header tokens, in priority order (the "_help" key dropped). */
export const ESP_TOKENS: [string, string[]][] = Object.entries(SETTINGS.esps)
  .filter(([k, v]) => !k.startsWith("_") && Array.isArray(v))
  .map(([k, v]) => [k, (v as string[]).map((t) => t.toLowerCase())]);

export interface AgentCfg {
  model: string;
  effort: Effort;
  max_tokens: number;
  batch: boolean;
  max_text_chars: number;
  history_size: number;
  prompt: string;
}

export function parseAgent(name: string, md: string, context = ""): { settings: Record<string, Val>; prompt: string } {
  const m = md.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n?^---[ \t]*\n?([\s\S]*)$/m);
  if (!m || !md.trimStart().startsWith("---")) throw new Error(`agents/${name}.md: missing the --- settings block at the top`);
  const settings: Record<string, Val> = {};
  for (const raw of m[1].split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").replace(/^#.*$/, "").trim();
    if (!line) continue;
    const kv = line.match(/^([a-z0-9_]+)\s*:\s*(.*)$/i);
    if (!kv) throw new Error(`agents/${name}.md: can't read setting line "${raw.trim()}"`);
    const v = kv[2].trim().replace(/^["']|["']$/g, "");
    settings[kv[1]] = v === "true" ? true : v === "false" ? false : v !== "" && !isNaN(Number(v)) ? Number(v) : v;
  }
  let prompt = m[2].trim().replace(/\{\{context\}\}/g, context.trim());
  prompt = prompt.replace(/\{\{([a-z0-9_]+)\}\}/gi, (all, k) => (k in settings ? String(settings[k]) : all));
  return { settings, prompt };
}

export interface Brand {
  name: string;
  /** IANA time zone for Day #, send times and weekdays. */
  timeZone: string;
  language: string;
  stripEmDashes: boolean;
  /** Everything after the --- block: what Claude knows about the brand. */
  context: string;
}

export function loadBrand(md = brandMd): Brand {
  const b = parseAgent("brand", md.replace(/^---\n[\s\S]*?\n---/, (h) => h.replace(/^#.*$/gm, "")));
  const str = (k: string, d: string) => (typeof b.settings[k] === "string" && (b.settings[k] as string).trim() ? (b.settings[k] as string) : d);
  const tz = str("time_zone", "UTC");
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
  } catch {
    throw new Error(`brand/brand.md: time_zone "${tz}" is not a valid IANA time zone`);
  }
  return {
    name: str("brand_name", "our brand").replace(/^\[FILL IN[^\]]*\]$/, "our brand"),
    timeZone: tz,
    language: str("language", "plain English"),
    stripEmDashes: b.settings.strip_em_dashes === true,
    context: b.prompt,
  };
}

/** Lines in brand/brand.md still marked [FILL IN …] (npm run brand:check). */
export function unfilled(md = brandMd): string[] {
  return md.split("\n").filter((l) => /\[FILL IN/i.test(l)).map((l) => l.trim());
}

export const BRAND = loadBrand();

export function loadBreakdown(md = breakdownMd, brand: Brand = BRAND, s: Settings = SETTINGS): AgentCfg {
  const a = parseAgent("breakdown", md, brand.context);
  const num = (k: string, d: number) => (typeof a.settings[k] === "number" ? (a.settings[k] as number) : d);
  const str = (k: string, d: string) => (typeof a.settings[k] === "string" ? (a.settings[k] as string) : d);
  const prompt = a.prompt.replace(/\{\{brand_name\}\}/g, brand.name).replace(/\{\{language\}\}/g, brand.language);
  return {
    model: str("model", "claude-opus-5-5"),
    effort: str("effort", "medium") as Effort,
    max_tokens: num("max_tokens", 16000),
    batch: s.batch.enabled && a.settings.batch !== false,
    max_text_chars: num("max_text_chars", 15000),
    history_size: num("history_size", 30),
    prompt,
  };
}

export const BREAKDOWN = loadBreakdown();
