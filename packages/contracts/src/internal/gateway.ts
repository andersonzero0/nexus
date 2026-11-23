import { z } from "zod";
import { ToolManifestEntrySchema, ToolResultContentSchema, TranscriptEntrySchema } from "./claim.js";

/** Postgres `text` and `jsonb` cannot hold U+0000: such a request is malformed, never a denial to record. */
const noNul = (s: string): boolean => !s.includes("\u0000");
const jsonHasNul = (v: unknown): boolean => {
  if (typeof v === "string") return !noNul(v);
  if (Array.isArray(v)) return v.some(jsonHasNul);
  if (v !== null && typeof v === "object") return Object.entries(v).some(([k, x]) => !noNul(k) || jsonHasNul(x));
  return false;
};

export const ToolCallRequestSchema = z.object({
  /** `${executionId}:${toolCallId}` */
  idempotencyKey: z.string().min(3).max(300).refine(noNul, "must not contain NUL"),
  stepId: z.uuid(),
  toolCallId: z.string().min(1).max(200).refine(noNul, "must not contain NUL"),
  toolKey: z.string().min(1).max(200).refine(noNul, "must not contain NUL"),
  input: z.unknown().refine((v) => !jsonHasNul(v), "input must not contain NUL characters"),
});
export type ToolCallRequest = z.infer<typeof ToolCallRequestSchema>;

export const ToolResultForModelSchema = z.object({ content: ToolResultContentSchema });
export type ToolResultForModel = z.infer<typeof ToolResultForModelSchema>;

export const ToolCallResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("succeeded"),
    invocationId: z.uuid(),
    result: ToolResultForModelSchema,
    truncated: z.boolean(),
    /** Spec 004: only from `tools.find`; offered from the next step. */
    addedTools: z.array(ToolManifestEntrySchema).optional(),
  }),
  z.object({ status: z.literal("failed"), invocationId: z.uuid(), error: z.object({ code: z.string(), message: z.string() }) }),
  z.object({ status: z.literal("denied"), invocationId: z.uuid(), reason: z.string(), /** Spec 004: denial code (reminder kind, quality signals). */ code: z.string().optional() }),
  z.object({ status: z.literal("pending_approval"), invocationId: z.uuid(), approvalRequestId: z.uuid() }),
  z.object({
    status: z.literal("held"),
    invocationId: z.uuid(),
    reason: z.enum(["user_control", "resource_unavailable", "resource_in_use"]),
    retryAfterMs: z.number().int().nonnegative(),
  }),
  z.object({ status: z.literal("cancelled"), invocationId: z.uuid() }),
]);
export type ToolCallResponse = z.infer<typeof ToolCallResponseSchema>;

/** `POST /internal/v1/executions/:id/reminder` (spec 004, FR-048). */
export const ReminderRequestSchema = z.object({
  runnerId: z.string().min(1).max(200),
  expectedVersion: z.number().int().nonnegative(),
  stepIndex: z.number().int().nonnegative(),
});
export type ReminderRequest = z.infer<typeof ReminderRequestSchema>;

export const ReminderResponseSchema = z.discriminatedUnion("sent", [
  z.object({ sent: z.literal(false) }),
  z.object({ sent: z.literal(true), version: z.number().int().nonnegative(), entry: TranscriptEntrySchema, kind: z.enum(["failure", "denial"]) }),
]);
export type ReminderResponse = z.infer<typeof ReminderResponseSchema>;

/** Denial code of any tool call made by a handoff turn (spec 003, R17). */
export const HANDOFF_NO_TOOLS = "HANDOFF_NO_TOOLS";

/** `POST /internal/v1/executions/:id/inbox` (spec 003, runtime-gateway §4). */
export const InboxRequestSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  stepIndex: z.number().int().nonnegative(),
  /** The caller's runner id: a request from a runner that does not hold the execution is refused (additive, optional). */
  runnerId: z.string().min(1).max(200).optional(),
});
export type InboxRequest = z.infer<typeof InboxRequestSchema>;
export const InboxResponseSchema = z.object({
  version: z.number().int().nonnegative(),
  /** One `user` entry per message, oldest first. */
  entries: z.array(TranscriptEntrySchema),
  delivered: z.number().int().nonnegative(),
});
export type InboxResponse = z.infer<typeof InboxResponseSchema>;

export const idempotencyKeyOf = (executionId: string, toolCallId: string): string => `${executionId}:${toolCallId}`;

/** Route allowlist of the internal API (FR-037): the ONLY routes the runtime may call. Method + path pattern. */
export const INTERNAL_ROUTE_ALLOWLIST = [
  "POST /executions/:id/claim",
  "POST /executions/:id/heartbeat",
  "POST /executions/:id/steps",
  "POST /executions/:id/steps/:stepId/retry",
  "POST /executions/:id/steps/:stepId/complete",
  "POST /executions/:id/transcript",
  "POST /executions/:id/events",
  "POST /executions/:id/tool-calls",
  "GET /executions/:id/tool-calls/:idempotencyKey",
  "POST /executions/:id/finish",
  // Spec 003: delivers pending owner messages of the caller's own reply turn; reads or changes no authority.
  "POST /executions/:id/inbox",
  // Spec 004: appends one platform-owned note to the caller's own transcript after a failed or denied last action.
  "POST /executions/:id/reminder",
  // Spec 004: a prompt test is one model step with no tools; its bundle and result change no authority.
  "POST /prompt-tests/:id/claim",
  "POST /prompt-tests/:id/result",
] as const;
export type InternalRoute = (typeof INTERNAL_ROUTE_ALLOWLIST)[number];
