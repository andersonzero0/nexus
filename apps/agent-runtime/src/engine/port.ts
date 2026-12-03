import type { JsonSchemaSchema, ModelSettings, TranscriptBlock, TranscriptEntry } from "@nexus/contracts";
import type { z } from "zod";

export type JsonSchema = z.infer<typeof JsonSchemaSchema>;

export interface EngineTool {
  readonly key: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

export interface EngineRequest {
  readonly modelId: string;
  readonly system: string;
  /** Provider-neutral transcript (user/assistant/tool). */
  readonly messages: readonly TranscriptEntry[];
  readonly tools: readonly EngineTool[];
  readonly settings: ModelSettings;
  /** `native`: images of tool results go to the model as images. `placeholder` (or absent): the model gets `[image: type]` text only. */
  readonly imageMode?: "native" | "placeholder";
  /** With `imageMode: native`: only this many of the most recent images are sent as images (default 3); the model's window decides. */
  readonly maxImages?: number;
  /** Aborting must stop the in-flight request promptly (SC-008) and reject with `EngineAbortedError`. */
  readonly signal: AbortSignal;
}

export type EngineStopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "pause_turn";

export interface EngineToolCall {
  readonly id: string;
  /** The NEXUS tool key (adapters map provider-safe names back). */
  readonly name: string;
  readonly input: unknown;
}

export interface EngineResult {
  readonly text: string;
  readonly toolCalls: readonly EngineToolCall[];
  readonly stopReason: EngineStopReason;
  readonly usage: { inputTokens: number; outputTokens: number; cacheReadTokens?: number };
  /** The model that answered (differs from the requested one when a refusal fallback applied). */
  readonly modelIdUsed: string;
  readonly refusal?: { category?: string };
  /** Provider blocks that must be replayed unmodified (e.g. signed thinking). */
  readonly opaque?: readonly TranscriptBlock[];
  readonly thinkingSummary?: string;
  /** Raw request/response for the (redacted) capture hook (FR-054). Must not contain credentials. */
  readonly capture?: { request: unknown; response: unknown };
}

/** Failure of a provider call. `retryable` drives the StepLoop's capped backoff. */
export class EngineError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
    readonly status?: number,
  ) {
    super(message);
    this.name = "EngineError";
  }
}

/** Stable code of a provider rejection because the prompt does not fit the model's context window (spec 003, R16). */
export const CONTEXT_WINDOW_EXCEEDED = "CONTEXT_WINDOW_EXCEEDED";

const CONTEXT_TOO_LONG = /context[ _-]?(length|window)|too long|exceeds? the (available )?context|maximum context|prompt is too long|input is too long|too many tokens/i;

/** Whether a provider error message says the prompt is too long (Ollama, OpenAI-compatible servers, Anthropic). */
export const isContextWindowError = (status: number | undefined, message: string): boolean =>
  (status === undefined || status === 400 || status === 413 || status === 422) && CONTEXT_TOO_LONG.test(message);

/** The provider's own error text, bounded; the control plane redacts it before it is stored. */
/**
 * A router such as OpenRouter answers a failed upstream call with a generic message ("Provider returned error") and keeps the cause in
 * `error.metadata` (`provider_name`, `raw`). Without it a run fails with nothing to act on.
 */
function upstreamDetail(error: unknown): string {
  if (typeof error !== "object" || error === null || !("metadata" in error)) return "";
  const meta = (error as { metadata?: { provider_name?: unknown; raw?: unknown } }).metadata;
  if (typeof meta !== "object" || meta === null) return "";
  const raw = typeof meta.raw === "string" ? meta.raw : meta.raw === undefined ? "" : JSON.stringify(meta.raw);
  const who = typeof meta.provider_name === "string" ? meta.provider_name : "";
  const detail = raw.replace(/\s+/g, " ").trim().slice(0, 300);
  return who || detail ? ` (${[who, detail].filter(Boolean).join(": ")})` : "";
}

export function providerErrorMessage(raw: string, fallback: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: unknown; message?: unknown };
    const e = parsed.error;
    const text = typeof e === "string" ? e : typeof e === "object" && e !== null && "message" in e && typeof e.message === "string" ? e.message : typeof parsed.message === "string" ? parsed.message : "";
    if (text) return `${text}${upstreamDetail(e)}`.slice(0, 600);
  } catch {
    // not JSON
  }
  return raw.trim() ? raw.trim().slice(0, 500) : fallback;
}

export class EngineAbortedError extends Error {
  constructor() {
    super("model request aborted");
    this.name = "EngineAbortedError";
  }
}

/**
 * The reasoning engine only *requests* tool calls (it never executes them) and holds no authority (Principle III).
 * Mastra, the direct SDKs and the scripted provider all implement this port (ADR-0002).
 */
export interface ReasoningEngine {
  readonly kind: string;
  step(req: EngineRequest): Promise<EngineResult>;
}

/** Provider-safe tool names (`^[A-Za-z0-9_-]{1,64}$`): `calculator.evaluate` ↔ `calculator__evaluate`. */
export class ToolNameMap {
  private readonly toKey = new Map<string, string>();

  constructor(tools: readonly EngineTool[]) {
    for (const t of tools) this.toKey.set(ToolNameMap.encode(t.key), t.key);
  }

  static encode(key: string): string {
    return key.replaceAll(".", "__").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  }

  decode(name: string): string {
    return this.toKey.get(name) ?? name;
  }
}
