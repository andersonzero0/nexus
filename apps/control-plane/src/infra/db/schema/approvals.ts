import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { APPROVAL_REQUEST_OUTCOMES, APPROVAL_REQUEST_STATUSES, RESOURCE_TYPES } from "@nexus/contracts";
import { bytea, inList, nexus, tstz } from "./_shared.js";
import { agents, tools } from "./agents.js";
import { executions, toolInvocations } from "./executions.js";
import { localUsers } from "./identity.js";
import { resources } from "./resources.js";

/**
 * Approval policy (data-model `approval_policies`): exactly one of `resource_type` (type-wide) / `resource_id`
 * (resource-specific, overrides type-wide). `is_default` rows mirror the capability catalog's defaults; they can be
 * changed but not deleted (deleting resets them). `expiry_s` null = never expires; expiry is always a rejection.
 */
export const approvalPolicies = nexus.table(
  "approval_policies",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    resourceType: text("resource_type"),
    resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "cascade" }),
    /** A policy for one integration tool (`mcp.invoke`): overrides the resource and type-wide ones. */
    toolId: uuid("tool_id").references(() => tools.id, { onDelete: "cascade" }),
    capabilityKey: text("capability_key").notNull(),
    requiresApproval: boolean("requires_approval").notNull(),
    expiryS: integer("expiry_s"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: tstz("created_at").notNull().defaultNow(),
    updatedAt: tstz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("approval_policies_type_uq").on(t.ownerId, t.capabilityKey, t.resourceType).where(sql`${t.resourceId} IS NULL AND ${t.toolId} IS NULL`),
    uniqueIndex("approval_policies_resource_uq").on(t.ownerId, t.capabilityKey, t.resourceId).where(sql`${t.resourceId} IS NOT NULL`),
    uniqueIndex("approval_policies_tool_uq").on(t.ownerId, t.capabilityKey, t.toolId).where(sql`${t.toolId} IS NOT NULL`),
    check("approval_policies_target_chk", sql`(${t.resourceType} IS NOT NULL)::int + (${t.resourceId} IS NOT NULL)::int + (${t.toolId} IS NOT NULL)::int = 1`),
    check("approval_policies_type_chk", sql`${t.resourceType} IS NULL OR ${inList(t.resourceType, RESOURCE_TYPES)}`),
    check("approval_policies_expiry_chk", sql`${t.expiryS} IS NULL OR ${t.expiryS} > 0`),
  ],
);

/**
 * One pending decision per approval-required tool call (data-model `approval_requests`). It survives restarts: no runner
 * holds it. The real input is kept ENCRYPTED (`input_ciphertext`, AES-GCM, bound to this request's id inside the sealed
 * payload) only so that the approved operation runs with exactly the parameters the user saw; it is wiped once the request
 * is resolved. No hash of it is stored (a hash of a low-entropy secret could be brute-forced). `params_masked` is what the UI shows.
 */
export const approvalRequests = nexus.table(
  "approval_requests",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    executionId: uuid("execution_id").notNull().references(() => executions.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "restrict" }),
    resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "set null" }),
    toolInvocationId: uuid("tool_invocation_id").notNull().references(() => toolInvocations.id, { onDelete: "cascade" }),
    capabilityKey: text("capability_key").notNull(),
    operation: text("operation").notNull(),
    paramsMasked: jsonb("params_masked").$type<unknown>().notNull(),
    inputCiphertext: bytea("input_ciphertext"),
    inputKeyVersion: integer("input_key_version"),
    policyId: uuid("policy_id").references(() => approvalPolicies.id, { onDelete: "set null" }),
    status: text("status").notNull().default("pending"),
    requestedAt: tstz("requested_at").notNull().defaultNow(),
    expiresAt: tstz("expires_at"),
    decidedAt: tstz("decided_at"),
    decisionNote: text("decision_note"),
    outcome: text("outcome"),
  },
  (t) => [
    uniqueIndex("approval_requests_invocation_uq").on(t.toolInvocationId),
    index("approval_requests_execution_idx").on(t.executionId),
    index("approval_requests_pending_idx").on(t.ownerId, t.requestedAt).where(sql`${t.status} = 'pending'`),
    check("approval_requests_status_chk", inList(t.status, APPROVAL_REQUEST_STATUSES)),
    check("approval_requests_outcome_chk", sql`${t.outcome} IS NULL OR ${inList(t.outcome, APPROVAL_REQUEST_OUTCOMES)}`),
    check("approval_requests_decided_chk", sql`(${t.status} = 'pending') = (${t.decidedAt} IS NULL)`),
  ],
);
