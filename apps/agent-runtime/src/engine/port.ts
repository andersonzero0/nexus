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
