// Claude transport: direct (with server-side refusal fallback) or the Message Batches API (50% off).
import Anthropic from "@anthropic-ai/sdk";
import { SETTINGS, type ModelPrice } from "./settings";

export interface AgentRequest {
  model: string;
  max_tokens: number;
  system: Array<{ type: "text"; text: string; cache_control?: { type: "ephemeral" } }>;
  output_config: { effort: string; format?: { type: "json_schema"; schema: Record<string, unknown> } };
  messages: any[];
}

export interface SlimMessage {
  model: string;
  content: any[];
  stop_reason: string | null;
  stop_details?: { category?: string | null; explanation?: string | null } | null;
  usage: { input_tokens: number; output_tokens: number; cache_creation_input_tokens?: number | null; cache_read_input_tokens?: number | null };
  batched: boolean;
}

export interface ClaudeEnv {
  ANTHROPIC_API_KEY: string;
}

export function client(env: ClaudeEnv): Anthropic {
  return new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 3 });
}

export function systemBlock(text: string): AgentRequest["system"] {
  return [{ type: "text", text, ...(SETTINGS.promptCache.enabled ? { cache_control: { type: "ephemeral" as const } } : {}) }];
}

function slim(m: any, batched: boolean): SlimMessage {
  return {
    model: m.model,
    content: (m.content ?? []).filter((b: any) => b.type !== "thinking" && b.type !== "redacted_thinking"),
    stop_reason: m.stop_reason,
    stop_details: m.stop_details ?? null,
    usage: {
      input_tokens: m.usage?.input_tokens ?? 0,
      output_tokens: m.usage?.output_tokens ?? 0,
      cache_creation_input_tokens: m.usage?.cache_creation_input_tokens ?? 0,
      cache_read_input_tokens: m.usage?.cache_read_input_tokens ?? 0,
    },
    batched,
  };
}

/** Immediate call at full price, with Anthropic's server-side refusal fallback. */
export async function callDirect(env: ClaudeEnv, req: AgentRequest): Promise<SlimMessage> {
  const res = await client(env).beta.messages.create({ ...(req as any), betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" });
  return slim(res, false);
}

export async function submitBatch(env: ClaudeEnv, customId: string, req: AgentRequest): Promise<string> {
  const batch = await client(env).messages.batches.create({ requests: [{ custom_id: customId, params: req as any }] });
  return batch.id;
}

export async function batchEnded(env: ClaudeEnv, id: string): Promise<boolean> {
  return (await client(env).messages.batches.retrieve(id)).processing_status === "ended";
}

export async function cancelBatch(env: ClaudeEnv, id: string): Promise<void> {
  await client(env).messages.batches.cancel(id).catch(() => undefined);
}

export async function batchResult(env: ClaudeEnv, id: string): Promise<SlimMessage | { error: string }> {
  for await (const r of await client(env).messages.batches.results(id)) {
    const res = r.result as any;
    if (res.type === "succeeded") return slim(res.message, true);
    return { error: `${res.type}${res.error?.error?.message ? `: ${res.error.error.message}` : ""}` };
  }
  return { error: "batch returned no result" };
}

/** Batch ids must be <=64 chars of [a-zA-Z0-9_-]. */
export function customId(label: string): string {
  return label.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64);
}

/** US$ for one response, from the price table in agents/settings.json. */
export function costOf(m: SlimMessage, pricing = SETTINGS.pricing): number {
  const p = (pricing[m.model] ?? pricing[m.model.replace(/-\d{8}$/, "")]) as ModelPrice | undefined;
  if (!p || typeof p !== "object") return 0;
  const u = m.usage;
  let usd =
    (u.input_tokens * p.input + u.output_tokens * p.output + (u.cache_creation_input_tokens ?? 0) * p.cacheWrite + (u.cache_read_input_tokens ?? 0) * p.cacheRead) / 1e6;
  if (m.batched) usd *= pricing.batchDiscount;
  return usd;
}
