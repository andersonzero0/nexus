import { z } from "zod";
import { ResourceTypeSchema } from "../catalog/capabilities.js";
import { IsoDateTimeSchema } from "./common.js";

export const APPROVAL_REQUEST_STATUSES = ["pending", "approved", "rejected", "expired", "cancelled"] as const;
export const ApprovalStatusSchema = z.enum(APPROVAL_REQUEST_STATUSES);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const APPROVAL_REQUEST_OUTCOMES = ["executed_succeeded", "executed_failed", "not_executed"] as const;
export const ApprovalOutcomeSchema = z.enum(APPROVAL_REQUEST_OUTCOMES);
export type ApprovalOutcome = z.infer<typeof ApprovalOutcomeSchema>;

/** Longest allowed expiry (30 days); `null` = never expires and expiry is always a rejection (FR-043). */
export const MAX_APPROVAL_EXPIRY_S = 30 * 86_400;
export const MAX_DECISION_NOTE_CHARS = 500;

/** `GET /approval-policies` row. `isDefault` marks seeded defaults (they can be changed but not deleted; delete resets). */
export const ApprovalPolicySchema = z.object({
  id: z.uuid(),
  resourceType: ResourceTypeSchema.nullable(),
  resourceId: z.uuid().nullable(),
  /** A policy for ONE integration tool (`mcp.invoke`); overrides the resource and type-wide ones. */
  toolId: z.uuid().nullable().optional(),
  capabilityKey: z.string(),
  requiresApproval: z.boolean(),
  expiryS: z.number().int().positive().nullable(),
  isDefault: z.boolean(),
});
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

const ExpiryS = z.number().int().min(1).max(MAX_APPROVAL_EXPIRY_S).nullable();

/** `POST /approval-policies`: exactly one of `resourceType` / `resourceId` / `toolId` (tool overrides resource overrides type-wide). */
export const ApprovalPolicyCreateSchema = z
  .object({
    resourceType: ResourceTypeSchema.optional(),
    resourceId: z.uuid().optional(),
    toolId: z.uuid().optional(),
    capabilityKey: z.string().min(1).max(64),
    requiresApproval: z.boolean(),
    expiryS: ExpiryS.optional(),
  })
  .strict()
  .refine((v) => [v.resourceType, v.resourceId, v.toolId].filter((x) => x !== undefined).length === 1, { path: ["resourceType"], message: "set exactly one of resourceType, resourceId or toolId" });
export type ApprovalPolicyCreate = z.infer<typeof ApprovalPolicyCreateSchema>;

export const ApprovalPolicyPatchSchema = z
  .object({ requiresApproval: z.boolean().optional(), expiryS: ExpiryS.optional() })
  .strict()
  .refine((v) => v.requiresApproval !== undefined || v.expiryS !== undefined, { message: "nothing to change" });
export type ApprovalPolicyPatch = z.infer<typeof ApprovalPolicyPatchSchema>;

export const ApprovalRequestSchema = z.object({
  id: z.uuid(),
  executionId: z.uuid(),
  agent: z.object({ id: z.uuid(), name: z.string() }),
  resource: z.object({ id: z.uuid(), name: z.string(), type: ResourceTypeSchema }).nullable(),
  /** The tool key the agent asked to run. */
  operation: z.string(),
  capabilityKey: z.string(),
  /** Parameters with `sensitive_params` masked and secrets redacted (FR-042). What is approved is what runs. */
  paramsMasked: z.unknown(),
  requestedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema.nullable(),
  status: ApprovalStatusSchema,
  decidedAt: IsoDateTimeSchema.nullable(),
  decisionNote: z.string().nullable(),
  outcome: ApprovalOutcomeSchema.nullable(),
  /** Spec 003: the conversation this request belongs to, so the tray can link to the chat (additive). */
  conversation: z.object({ id: z.uuid(), title: z.string() }).nullable().optional(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

export const ApprovalListQuerySchema = z.object({
  status: ApprovalStatusSchema.optional(),
  executionId: z.uuid().optional(),
});
export type ApprovalListQuery = z.infer<typeof ApprovalListQuerySchema>;

/** `POST /approvals/:id/approve|reject` body. */
export const ApprovalDecisionSchema = z.object({ note: z.string().trim().max(MAX_DECISION_NOTE_CHARS).optional() }).strict();
export type ApprovalDecision = z.infer<typeof ApprovalDecisionSchema>;

/** `approvals` realtime topic deltas (websocket-protocol §topics): created / decided. */
export const ApprovalTopicEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("approval.created"), approval: ApprovalRequestSchema }),
  z.object({ type: z.literal("approval.decided"), approval: ApprovalRequestSchema }),
]);
export type ApprovalTopicEvent = z.infer<typeof ApprovalTopicEventSchema>;

export const ApprovalsSnapshotSchema = z.object({ items: z.array(ApprovalRequestSchema) });
export type ApprovalsSnapshot = z.infer<typeof ApprovalsSnapshotSchema>;
