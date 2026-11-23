import { z } from "zod";
import { IsoDateTimeSchema, PaginationQuerySchema } from "./common.js";
import { LimitsSchema } from "./agents.js";
import { ActivitySchema, ExecutionStateSchema, UsageSchema } from "../ws/events.js";

export const MAX_TASK_CHARS = 20_000;

/** `POST /agents/:id/executions` body (FR-012): `task` 1–20,000 chars, optional narrowing of the resource scope. */
export const ExecutionSubmitSchema = z
  .object({
    task: z.string().trim().min(1).max(MAX_TASK_CHARS),
    resourceScope: z.array(z.uuid()).max(100).optional(),
  })
  .strict();
export type ExecutionSubmit = z.infer<typeof ExecutionSubmitSchema>;

export const ExecutionSubmittedSchema = z.object({ executionId: z.uuid(), state: z.literal("queued") });
export type ExecutionSubmitted = z.infer<typeof ExecutionSubmittedSchema>;

export const ExecutionUsageSchema = UsageSchema.extend({ estCostUsd: z.number().nonnegative().nullable() });
export type ExecutionUsage = z.infer<typeof ExecutionUsageSchema>;

export const ExecutionSummarySchema = z.object({
  id: z.uuid(),
  agent: z.object({ id: z.uuid(), name: z.string() }),
  task: z.string(),
  state: ExecutionStateSchema,
  activity: ActivitySchema,
  startedAt: IsoDateTimeSchema.nullable(),
  endedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  durationMs: z.number().int().nonnegative().nullable(),
  estCostUsd: z.number().nonnegative().nullable(),
});
export type ExecutionSummary = z.infer<typeof ExecutionSummarySchema>;

export const ExecutionErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  stepId: z.uuid().optional(),
  toolInvocationId: z.uuid().optional(),
  provider: z.string().optional(),
});
export type ExecutionError = z.infer<typeof ExecutionErrorSchema>;

export const ExecutionDetailSchema = ExecutionSummarySchema.extend({
  stateReason: z.string().nullable(),
  result: z.string().nullable(),
  error: ExecutionErrorSchema.nullable(),
  limits: LimitsSchema,
  usage: ExecutionUsageSchema,
  stepCount: z.number().int().nonnegative(),
  resourceScope: z.array(z.uuid()),
  pendingApprovals: z.array(z.uuid()),
  activeResourceId: z.uuid().nullable(),
  lastSeq: z.number().int().nonnegative(),
  cancelRequestedAt: IsoDateTimeSchema.nullable(),
  /** A pause was requested and takes effect at the next step boundary. */
  pauseRequestedAt: IsoDateTimeSchema.nullable(),
  /** FR-017: pause needs a durable-suspension mechanism; otherwise the control is unavailable, with this explanation. */
  pauseSupported: z.boolean(),
  pauseUnsupportedReason: z.string().nullable(),
  /** Spec 003: set when this execution is a conversation turn (additive). */
  conversation: z.object({ id: z.uuid(), title: z.string(), turnNumber: z.number().int().positive(), kind: z.enum(["reply", "handoff"]) }).nullable().optional(),
  /** Spec 004: the base mode and version this run received; `null` for runs that started before the feature (additive). */
  prompt: z.object({ baseMode: z.enum(["default", "custom", "off"]), baseVersion: z.number().int().positive().nullable() }).nullable().optional(),
});
export type ExecutionDetail = z.infer<typeof ExecutionDetailSchema>;

export const ExecutionListQuerySchema = PaginationQuerySchema.extend({
  agentId: z.uuid().optional(),
  state: ExecutionStateSchema.optional(),
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
  /** Spec 003: `task` (default) excludes conversation turns, `all` includes them. */
  kind: z.enum(["task", "all"]).default("task"),
});
export type ExecutionListQuery = z.infer<typeof ExecutionListQuerySchema>;

export const EventsQuerySchema = z.object({
  afterSeq: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});
export type EventsQuery = z.infer<typeof EventsQuerySchema>;

export const STEP_STATUSES = ["running", "completed", "failed", "cancelled"] as const;
export const ExecutionStepSchema = z.object({
  id: z.uuid(),
  executionId: z.uuid(),
  index: z.number().int().nonnegative(),
  status: z.enum(STEP_STATUSES),
  modelId: z.string(),
  providerKind: z.string(),
  stopReason: z.string().nullable(),
  usage: UsageSchema,
  estCostUsd: z.number().nonnegative().nullable(),
  retries: z.number().int().nonnegative(),
  captureAvailable: z.boolean(),
  startedAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema.nullable(),
});
export type ExecutionStep = z.infer<typeof ExecutionStepSchema>;

export const TOOL_INVOCATION_STATUSES = [
  "requested",
  "denied",
  "awaiting_approval",
  "held",
  "executing",
  "succeeded",
  "failed",
  "outcome_unknown",
  "cancelled",
  "rejected",
] as const;
export const ToolInvocationStatusSchema = z.enum(TOOL_INVOCATION_STATUSES);
export type ToolInvocationStatus = z.infer<typeof ToolInvocationStatusSchema>;

export const TOOL_DECISIONS = ["allowed", "denied", "approval_required", "held"] as const;

export const ToolInvocationSchema = z.object({
  id: z.uuid(),
  executionId: z.uuid(),
  stepId: z.uuid(),
  toolCallId: z.string(),
  toolKey: z.string(),
  resourceId: z.uuid().nullable(),
  capabilityKey: z.string().nullable(),
  /** Redacted and masked per `sensitive_params`. */
  params: z.unknown(),
  decision: z.enum(TOOL_DECISIONS).nullable(),
  decisionReason: z.string().nullable(),
  status: ToolInvocationStatusSchema,
  resultSummary: z.unknown().nullable(),
  truncated: z.boolean(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  requestedAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.nullable(),
  endedAt: IsoDateTimeSchema.nullable(),
});
export type ToolInvocation = z.infer<typeof ToolInvocationSchema>;

export const CancelResultSchema = z.object({ state: ExecutionStateSchema });
export type CancelResult = z.infer<typeof CancelResultSchema>;

/** `POST /executions/:id/pause|resume` (202): `pauseRequested` while the pause waits for the next step boundary. */
export const PauseResultSchema = z.object({ state: ExecutionStateSchema, pauseRequested: z.boolean() });
export type PauseResult = z.infer<typeof PauseResultSchema>;

/** `GET /executions/:id/tool-invocations/:invId/output`: the full bounded output (redacted), not the 32 KB model view. */
export const ToolOutputSchema = z.object({
  invocationId: z.uuid(),
  text: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  /** True when the model only saw a shortened version of this output. */
  truncatedForModel: z.boolean(),
});
export type ToolOutput = z.infer<typeof ToolOutputSchema>;

/** `GET /executions/:id/steps/:stepId/model-capture` (FR-054): the redacted request/response of one model call. */
export const ModelCaptureSchema = z.object({
  stepId: z.uuid(),
  request: z.unknown(),
  response: z.unknown(),
  usage: UsageSchema,
  estCostUsd: z.number().nonnegative().nullable(),
});
export type ModelCapture = z.infer<typeof ModelCaptureSchema>;
