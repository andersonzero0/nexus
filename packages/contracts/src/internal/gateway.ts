import { z } from "zod";
import { ToolResultContentSchema } from "./claim.js";

export const ToolCallRequestSchema = z.object({
  /** `${executionId}:${toolCallId}` */
  idempotencyKey: z.string().min(3).max(300),
  stepId: z.uuid(),
  toolCallId: z.string().min(1).max(200),
  toolKey: z.string().min(1).max(200),
  input: z.unknown(),
});
export type ToolCallRequest = z.infer<typeof ToolCallRequestSchema>;

export const ToolResultForModelSchema = z.object({ content: ToolResultContentSchema });
export type ToolResultForModel = z.infer<typeof ToolResultForModelSchema>;

export const ToolCallResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("succeeded"), invocationId: z.uuid(), result: ToolResultForModelSchema, truncated: z.boolean() }),
  z.object({ status: z.literal("failed"), invocationId: z.uuid(), error: z.object({ code: z.string(), message: z.string() }) }),
  z.object({ status: z.literal("denied"), invocationId: z.uuid(), reason: z.string() }),
  z.object({ status: z.literal("pending_approval"), invocationId: z.uuid(), approvalRequestId: z.uuid() }),
  z.object({
    status: z.literal("held"),
    invocationId: z.uuid(),
    reason: z.enum(["user_control", "resource_unavailable"]),
    retryAfterMs: z.number().int().nonnegative(),
  }),
  z.object({ status: z.literal("cancelled"), invocationId: z.uuid() }),
]);
export type ToolCallResponse = z.infer<typeof ToolCallResponseSchema>;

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
] as const;
export type InternalRoute = (typeof INTERNAL_ROUTE_ALLOWLIST)[number];
