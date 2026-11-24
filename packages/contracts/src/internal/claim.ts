import { z } from "zod";
import { LimitsSchema, ModelSettingsSchema } from "../rest/agents.js";
import { ProviderKindSchema } from "../rest/providers.js";
import { UsageSchema } from "../ws/events.js";

export const JsonSchemaSchema = z.record(z.string(), z.unknown());

/** Content blocks of the provider-neutral transcript (data-model `transcript_entries`). */
export const ToolResultContentSchema = z.array(
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({ type: z.literal("image"), mediaType: z.enum(["image/webp", "image/png"]), dataBase64: z.string() }),
  ]),
);
export type ToolResultContent = z.infer<typeof ToolResultContentSchema>;

export const TranscriptBlockSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_call"), id: z.string().min(1), name: z.string().min(1), input: z.unknown() }),
  z.object({ type: z.literal("tool_result"), toolCallId: z.string().min(1), content: ToolResultContentSchema, isError: z.boolean().optional() }),
  /** Opaque provider blocks (e.g. signed thinking) kept unmodified for replay. */
  z.object({ type: z.literal("opaque"), provider: z.string(), data: z.unknown() }),
]);
export type TranscriptBlock = z.infer<typeof TranscriptBlockSchema>;

export const TRANSCRIPT_ROLES = ["system", "user", "assistant", "tool"] as const;
export const TranscriptEntrySchema = z.object({
  role: z.enum(TRANSCRIPT_ROLES),
  content: z.array(TranscriptBlockSchema),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntrySchema>;

export const ToolManifestEntrySchema = z.object({
  key: z.string(),
  description: z.string(),
  inputSchema: JsonSchemaSchema,
  kind: z.enum(["global", "resource", "mcp"]),
});
export type ToolManifestEntry = z.infer<typeof ToolManifestEntrySchema>;

export const ClaimRequestSchema = z.object({ runnerId: z.string().min(1).max(200), jobKind: z.enum(["start", "continue"]) });
export type ClaimRequest = z.infer<typeof ClaimRequestSchema>;

export const ClaimBundleSchema = z.object({
  execution: z.object({
    id: z.uuid(),
    task: z.string(),
    limits: LimitsSchema,
    transcriptVersion: z.number().int().nonnegative(),
    /** Index the next model step must use (steps already recorded; a `continue` job resumes after them). */
    nextStepIndex: z.number().int().nonnegative().default(0),
    /** The most recent step: tool calls still unresolved at a `continue` claim are replayed under it. */
    lastStepId: z.uuid().optional(),
    /** Spec 003: present for conversation turns only. */
    conversation: z.object({ id: z.uuid(), turnNumber: z.number().int().positive(), kind: z.enum(["reply", "handoff"]) }).optional(),
  }),
  agent: z.object({
    id: z.uuid(),
    name: z.string(),
    /** Spec 004: the assembled system text (layers 1–4); equals the owner's text when no platform layer applies. */
    instructions: z.string(),
    /** Deprecated by spec 004: memory is a prompt layer now, so this is always `[]`. */
    memoryItems: z.array(z.string()),
    /** Spec 004: reminders enabled for this run (frozen at the first claim); absent = false. */
    reminders: z.boolean().optional(),
  }),
  model: z.object({
    providerKind: ProviderKindSchema,
    baseUrl: z.string().optional(),
    /** Decrypted; memory only; registered with the redactor; never logged. */
    apiKey: z.string().optional(),
    modelId: z.string(),
    settings: ModelSettingsSchema,
    /** Whether request/response captures are kept (FR-054). */
    captureEnabled: z.boolean(),
    /** Spec 003, turns only: the model's context window, where it came from, and the conversation's tokens-per-char calibration. */
    contextWindow: z.number().int().positive().nullable().optional(),
    contextWindowSource: z.enum(["provider", "runtime_probe", "assumed_default"]).nullable().optional(),
    tokensPerChar: z.number().positive().nullable().optional(),
    /** Image pipeline: the model sees images (catalog flag; absent = no). The runtime sends `image_url` parts only when true. */
    supportsVision: z.boolean().optional(),
    /** Spec 004: chars the gateway keeps of a text tool result (informative for the runtime guard). */
    excerptChars: z.number().int().positive().optional(),
  }),
  tools: z.array(ToolManifestEntrySchema),
  transcript: z.array(TranscriptEntrySchema),
  executionToken: z.string().min(16),
  leaseTtlS: z.number().int().positive(),
});
export type ClaimBundle = z.infer<typeof ClaimBundleSchema>;

export const HeartbeatRequestSchema = z.object({ runnerId: z.string().min(1) });
export const HeartbeatResponseSchema = z.object({
  leaseExpiresAt: z.iso.datetime({ offset: true }),
  controls: z.object({ cancel: z.boolean(), pause: z.boolean() }),
  limits: z.object({
    stepsLeft: z.number().int(),
    secondsLeft: z.number(),
    spendLeftUsd: z.number().nullable().optional(),
  }),
  /** Spec 003: owner messages waiting for this turn (absent = 0; always 0 for tasks and handoff turns). */
  inbox: z.object({ pending: z.number().int().nonnegative() }).optional(),
});
export type HeartbeatResponse = z.infer<typeof HeartbeatResponseSchema>;

export const StepStartRequestSchema = z.object({ index: z.number().int().nonnegative(), modelId: z.string().min(1) });
export type StepStartRequest = z.infer<typeof StepStartRequestSchema>;
export const StepStartResponseSchema = z.object({ stepId: z.uuid() });

export const RetryReportSchema = z.object({
  attempt: z.number().int().positive().max(3),
  delayMs: z.number().int().nonnegative().max(5000),
  error: z.object({ status: z.number().int().optional(), code: z.string(), message: z.string() }),
});
export type RetryReport = z.infer<typeof RetryReportSchema>;

export const STOP_REASONS = ["end_turn", "tool_use", "max_tokens", "refusal", "pause_turn", "error"] as const;
export const LIMIT_KINDS = ["max_steps", "max_duration", "max_spend"] as const;
export const LimitKindSchema = z.enum(LIMIT_KINDS);
export type LimitKind = z.infer<typeof LimitKindSchema>;

export const StepCompletionSchema = z.object({
  stopReason: z.enum(STOP_REASONS),
  /** Differs from the requested model when refusal fallback applied. */
  modelIdUsed: z.string(),
  usage: UsageSchema.pick({ inputTokens: true, outputTokens: true, cacheReadTokens: true }),
  refusal: z.object({ category: z.string().optional() }).optional(),
  /** Spec 003, turns only: chars of system + tools + transcript sent; calibrates tokens per char. */
  promptChars: z.number().int().nonnegative().optional(),
  /** Runtime-redacted; the control plane re-redacts; dropped if capture is disabled. */
  capture: z.object({ request: z.unknown(), response: z.unknown() }).optional(),
});
export type StepCompletion = z.infer<typeof StepCompletionSchema>;
export const StepCompletionResponseSchema = z.object({
  estCostUsd: z.number().nonnegative().nullable(),
  limitReached: LimitKindSchema.optional(),
});
export type StepCompletionResponse = z.infer<typeof StepCompletionResponseSchema>;

export const TranscriptAppendSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  entries: z.array(TranscriptEntrySchema).min(1).max(50),
});
export type TranscriptAppend = z.infer<typeof TranscriptAppendSchema>;
export const TranscriptAppendResponseSchema = z.object({ version: z.number().int().nonnegative() });

/** The runtime may only emit these two event types (runtime-gateway §3). */
export const RuntimeEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("agent.message"), payload: z.object({ text: z.string().max(100_000) }) }),
  z.object({
    type: z.literal("execution.activity_changed"),
    payload: z.object({ activity: z.enum(["idle", "thinking", "requesting_tool", "executing", "finished"]) }),
  }),
]);
export type RuntimeEvent = z.infer<typeof RuntimeEventSchema>;
export const RuntimeEventsRequestSchema = z.object({ events: z.array(RuntimeEventSchema).min(1).max(50) });

export const FinishRequestSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("completed"), result: z.string() }),
  z.object({
    outcome: z.literal("failed"),
    error: z.object({
      code: z.string(),
      message: z.string(),
      provider: z.string().optional(),
      /** Spec 003: used by the window guard. */
      details: z.object({ estimateTokens: z.number().int().nonnegative() }).optional(),
    }),
  }),
  z.object({ outcome: z.literal("suspended"), reason: z.enum(["approval_pending", "paused", "held"]) }),
  z.object({ outcome: z.literal("cancelled") }),
]);
export type FinishRequest = z.infer<typeof FinishRequestSchema>;
