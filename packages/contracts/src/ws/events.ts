import { z } from "zod";

/** Execution states (data-model "Execution state machine"). */
export const EXECUTION_STATES = [
  "queued",
  "initializing",
  "running",
  "waiting_for_approval",
  "paused",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
] as const;
export const ExecutionStateSchema = z.enum(EXECUTION_STATES);
export type ExecutionState = z.infer<typeof ExecutionStateSchema>;

export const ACTIVITIES = [
  "idle",
  "thinking",
  "requesting_tool",
  "executing",
  "waiting_for_approval",
  "waiting_for_resource",
  "held_by_user",
  "finished",
] as const;
export const ActivitySchema = z.enum(ACTIVITIES);
export type Activity = z.infer<typeof ActivitySchema>;

export const ACTORS = ["user", "platform", "runtime", "agent"] as const;

export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative().optional(),
  cacheWriteTokens: z.number().int().nonnegative().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

const base = {
  id: z.uuid(),
  executionId: z.uuid(),
  seq: z.number().int().positive(),
  at: z.iso.datetime({ offset: true }),
  actor: z.enum(ACTORS),
  stepId: z.uuid().optional(),
  toolInvocationId: z.uuid().optional(),
  resourceId: z.uuid().optional(),
  visualCaptureId: z.uuid().optional(),
  approvalRequestId: z.uuid().optional(),
  traceId: z.string().optional(),
};

const ev = <T extends string, P extends z.ZodRawShape>(type: T, payload: P) =>
  z.object({ ...base, type: z.literal(type), payload: z.object(payload) });

const ErrorInfo = z.object({ status: z.number().int().optional(), code: z.string(), message: z.string() });
const INPUT_KINDS = ["click", "move", "drag", "scroll", "key", "type"] as const;

export const ExecutionEventSchema = z.discriminatedUnion("type", [
  ev("execution.state_changed", { from: ExecutionStateSchema.nullable(), to: ExecutionStateSchema, reason: z.string().optional(), activity: ActivitySchema }),
  ev("execution.activity_changed", { activity: ActivitySchema }),
  ev("execution.queued_waiting", { resourceId: z.uuid(), resourceName: z.string(), waitLimitS: z.number().int().positive().nullable() }),
  ev("step.started", { index: z.number().int().nonnegative() }),
  ev("model.call_started", { modelId: z.string(), provider: z.string() }),
  ev("model.retry_scheduled", { attempt: z.number().int().positive(), delayMs: z.number().int().nonnegative(), error: ErrorInfo }),
  ev("model.call_completed", {
    modelId: z.string(),
    stopReason: z.string(),
    usage: UsageSchema,
    estCostUsd: z.number().nonnegative().nullable(),
    captureAvailable: z.boolean(),
    thinkingSummary: z.string().optional(),
  }),
  ev("model.refused", { modelId: z.string(), category: z.string().optional(), fallbackModelId: z.string().optional() }),
  ev("agent.message", { text: z.string() }),
  /** Spec 003: an owner message entered this turn's transcript (turn start or inbox delivery, FR-013). */
  ev("conversation.message_delivered", { messageId: z.uuid(), ordinal: z.number().int().positive(), text: z.string(), stepIndex: z.number().int().nonnegative().nullable() }),
  ev("tool.requested", { toolKey: z.string(), resourceId: z.uuid().optional(), capabilityKey: z.string().optional(), paramsMasked: z.unknown() }),
  ev("tool.authorized", { grantId: z.uuid().optional(), decision: z.literal("allowed") }),
  ev("tool.denied", { reason: z.string(), code: z.string() }),
  ev("tool.held", { reason: z.enum(["user_control", "resource_unavailable", "resource_in_use"]) }),
  ev("tool.executing", {}),
  ev("tool.succeeded", { durationMs: z.number().int().nonnegative(), resultSummary: z.string(), truncated: z.boolean() }),
  ev("tool.failed", { durationMs: z.number().int().nonnegative(), error: z.object({ code: z.string(), message: z.string() }) }),
  ev("tool.outcome_unknown", { safeToRetry: z.boolean() }),
  ev("approval.requested", {
    approvalRequestId: z.uuid(),
    operation: z.string(),
    resourceId: z.uuid().optional(),
    paramsMasked: z.unknown(),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
  }),
  ev("approval.decided", { approvalRequestId: z.uuid(), decision: z.enum(["approved", "rejected", "expired", "cancelled"]), note: z.string().optional() }),
  ev("resource.acquired", { resourceId: z.uuid(), exclusive: z.boolean() }),
  ev("resource.released", { resourceId: z.uuid(), exclusive: z.boolean() }),
  ev("resource.in_use", { resourceId: z.uuid(), resourceType: z.string() }),
  ev("resource.unavailable", { resourceId: z.uuid(), reason: z.string() }),
  ev("resource.control_taken", { resourceId: z.uuid() }),
  ev("resource.control_returned", { resourceId: z.uuid() }),
  ev("visual.captured", { visualCaptureId: z.uuid(), resourceId: z.uuid().optional(), toolInvocationId: z.uuid().optional(), width: z.number().int().positive(), height: z.number().int().positive() }),
  ev("capture.failed", { toolInvocationId: z.uuid().optional(), resourceId: z.uuid().optional(), error: z.string() }),
  ev("input.activity", {
    resourceId: z.uuid(),
    kind: z.enum(INPUT_KINDS),
    x: z.number().optional(),
    y: z.number().optional(),
    keys: z.array(z.string()).optional(),
    textMasked: z.string().optional(),
  }),
  ev("grant.revoked", { grantId: z.uuid(), resourceId: z.uuid().optional(), toolKey: z.string().optional() }),
  ev("limit.reached", { limit: z.enum(["max_steps", "max_duration", "max_spend"]), value: z.number() }),
  ev("execution.result", { result: z.string() }),
  ev("execution.error", { code: z.string(), message: z.string(), stepId: z.uuid().optional(), toolInvocationId: z.uuid().optional() }),
  ev("warning", { code: z.string(), message: z.string() }),
  // Spec 004 (FR-048): a platform note appended once per run after a failed or denied last action. Written by the platform, never by the runtime.
  ev("platform.reminder", { kind: z.enum(["failure", "denial"]), code: z.string(), text: z.string() }),
]);
export type ExecutionEvent = z.infer<typeof ExecutionEventSchema>;
export type ExecutionEventType = ExecutionEvent["type"];
export const EXECUTION_EVENT_TYPES = ExecutionEventSchema.options.map((o) => o.shape.type.value) as readonly ExecutionEventType[];
