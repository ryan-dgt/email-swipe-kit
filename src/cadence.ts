// A brand's email funnel from the emails we have received: day numbers, gaps, the welcome
// series, how often it sends and when. Pure functions (no I/O) so they are easy to test.
import { BRAND } from "./settings";
import { daysBetween, localDate } from "./text";

export interface CadenceInput {
  id: string;
  url: string;
  received: string; // ISO
  subject: string;
  type: string;
  stage: string;
  pipeline: string;
  /** Signed link to the email's HTML source (shown in the brand's funnel table). */
  html?: string;
}

export interface FunnelRow extends CadenceInput {
  num: number;
  day: number;
  gapHours: number | null;
}

export interface Cadence {
  rows: FunnelRow[];
  /** Day 0: the brand's "Signed up" date if set (and not after the first email), else the first email. */
  anchor: string;
  anchorLabel: "sign-up" | "first email";
  welcome: { count: number; days: number[]; spanDays: number } | null;
  emailsPerWeek: number | null;
  campaignsPerWeek: number | null;
  medianGapDays: number | null;
  usualSend: string;
  welcomeText: string;
  summary: string[];
}

const DAY_MS = 86400000;
const round1 = (n: number) => Math.round(n * 10) / 10;
const iso = (s: string) => new Date(s).toISOString();

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const tzPart = (isoStr: string, tz: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, ...o }).format(new Date(isoStr));
const tzHour = (isoStr: string, tz: string) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(new Date(isoStr)));
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function hourLabel(h: number): string {
  const hh = Math.round(h) % 24;
  return hh === 0 ? "midnight" : hh === 12 ? "midday" : hh < 12 ? `${hh} am` : `${hh - 12} pm`;
}

/** "+45m", "+26h", "+3.5d" */
export function gapLabel(hours: number | null): string {
  if (hours === null) return "start";
  if (hours < 1) return `+${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `+${Math.round(hours)}h`;
  return `+${round1(hours / 24)}d`;
}

/** Emails per week across a span of emails (null until there's at least a week of history). */
function perWeek(times: string[]): number | null {
  if (times.length < 2) return null;
  const spanDays = (Date.parse(times[times.length - 1]) - Date.parse(times[0])) / DAY_MS;
  if (spanDays < 7) return null;
  return round1((times.length - 1) / (spanDays / 7));
}

export function computeCadence(input: CadenceInput[], signedUp?: string | null, tz: string = BRAND.timeZone): Cadence {
  const sorted = [...input].sort((a, b) => iso(a.received).localeCompare(iso(b.received)));
  const first = sorted[0] ? iso(sorted[0].received) : new Date().toISOString();
  const useSignup = !!signedUp && !isNaN(Date.parse(signedUp)) && localDate(iso(signedUp), tz) <= localDate(first, tz);
  const anchor = useSignup ? iso(signedUp!) : first;

  const rows: FunnelRow[] = sorted.map((r, i) => ({
    ...r,
    num: i + 1,
    day: daysBetween(anchor, iso(r.received), tz),
    gapHours: i === 0 ? null : (Date.parse(r.received) - Date.parse(sorted[i - 1].received)) / 3600000,
  }));

  const welcomeRows = rows.filter((r) => r.stage === "Welcome series");
  const welcome = welcomeRows.length
    ? { count: welcomeRows.length, days: welcomeRows.map((r) => r.day), spanDays: welcomeRows[welcomeRows.length - 1].day - welcomeRows[0].day }
    : null;

  const gaps = rows.map((r) => r.gapHours).filter((g): g is number => g !== null);
  const med = median(gaps);
  const marketing = rows.filter((r) => r.type !== "Opt-in confirmation" && r.stage !== "Confirmation / Transactional");
  const times = rows.map((r) => iso(r.received));
  const campaignTimes = rows.filter((r) => r.stage === "Campaign").map((r) => iso(r.received));

  // When it usually sends: weekdays that carry a real share of the sends, plus the median local hour.
  let usualSend = "";
  if (marketing.length >= 3) {
    const counts = new Map<string, number>();
    for (const r of marketing) {
      const d = tzPart(iso(r.received), tz, { weekday: "short" }).slice(0, 3);
      counts.set(d, (counts.get(d) ?? 0) + 1);
    }
    const top = [...counts.entries()]
      .filter(([, c]) => c >= 2 && c / marketing.length >= 0.25)
      .sort((a, b) => b[1] - a[1] || WEEKDAYS.indexOf(a[0]) - WEEKDAYS.indexOf(b[0]))
      .slice(0, 3)
      .map(([d]) => d)
      .sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
    const hour = median(marketing.map((r) => tzHour(iso(r.received), tz)));
    usualSend = [top.length ? top.join(" & ") : "no set day", hour !== null ? `~${hourLabel(hour)}` : ""].filter(Boolean).join(" · ");
  }

  const welcomeText = welcome
    ? `${welcome.count} email${welcome.count === 1 ? "" : "s"} over ${welcome.spanDays} day${welcome.spanDays === 1 ? "" : "s"}: ${welcome.days.map((d) => `D${d}`).join(", ")}`
    : "";

  const spanDays = rows.length ? rows[rows.length - 1].day - rows[0].day : 0;
  const summary: string[] = [];
  if (welcome) summary.push(`Welcome series: ${welcomeText}.`);
  summary.push(
    `${rows.length} email${rows.length === 1 ? "" : "s"} over ${spanDays} day${spanDays === 1 ? "" : "s"}` +
      (perWeek(times) !== null ? `, about ${perWeek(times)} a week` : "") +
      (med !== null ? `, median gap ${gapLabel(med).replace("+", "")}` : "") +
      ".",
  );
  if (perWeek(campaignTimes) !== null) summary.push(`Campaigns: about ${perWeek(campaignTimes)} a week.`);
  if (usualSend) summary.push(`Usually sends: ${usualSend} (${tz} time).`);
  summary.push(`Day 0 = ${useSignup ? `sign-up date (${localDate(anchor, tz)})` : "the first email received"}.`);

  return {
    rows,
    anchor,
    anchorLabel: useSignup ? "sign-up" : "first email",
    welcome,
    emailsPerWeek: perWeek(times),
    campaignsPerWeek: perWeek(campaignTimes),
    medianGapDays: med === null ? null : round1(med / 24),
    usualSend,
    welcomeText,
    summary,
  };
}

/** "Sat 8 Nov, 7:02 pm" in the brand's time zone. */
export function sentLabel(isoStr: string, tz: string = BRAND.timeZone): string {
  return tzPart(isoStr, tz, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).replace(/\s+/g, " ");
}
