import { ACTIVITIES, ACTORS, EXECUTION_STATES, STEP_STATUSES, TOOL_DECISIONS, TOOL_INVOCATION_STATUSES, TRANSCRIPT_ROLES } from "@nexus/contracts";
import type { ExecutionError, ExecutionUsage, Limits, TranscriptBlock, Usage } from "@nexus/contracts";
import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, numeric, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { inList, nexus, tstz } from "./_shared.js";
import { agents, tools } from "./agents.js";
import { blobs } from "./blobs.js";
import { localUsers } from "./identity.js";
import { resources } from "./resources.js";

export interface AgentSnapshot {
  readonly name: string;
  readonly modelId: string | null;
  readonly providerKind: string | null;
  readonly providerCredentialId: string | null;
  readonly instructionsSha256: string;
  readonly toolKeys: string[];
  readonly limits: Limits;
}

export const executions = nexus.table(
  "executions",
  {
    id: uuid("id").primaryKey(),
    ownerId: uuid("owner_id").notNull().references(() => localUsers.id, { onDelete: "cascade" }),
    /** Kept after agent soft delete. */
    agentId: uuid("agent_id").notNull().references(() => agents.id, { onDelete: "restrict" }),
    agentSnapshot: jsonb("agent_snapshot").$type<AgentSnapshot>().notNull(),
    /** 1–20,000 chars, redacted. */
    task: text("task").notNull(),
    state: text("state").notNull().default("queued"),
    stateReason: text("state_reason"),
    activity: text("activity").notNull().default("idle"),
    resourceScope: jsonb("resource_scope").$type<string[]>().notNull().default([]),
    limits: jsonb("limits").$type<Limits>().notNull(),
    result: text("result"),
    error: jsonb("error").$type<ExecutionError>(),
    /** Event sequence counter; the gap-free allocator locks this row. */
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    stepCount: integer("step_count").notNull().default(0),
    usage: jsonb("usage").$type<ExecutionUsage>().notNull(),
    runnerId: text("runner_id"),
    runnerLeaseExpiresAt: tstz("runner_lease_expires_at"),
    /** Hash of the per-execution token (revoked at terminal state). */
    executionTokenHash: text("execution_token_hash"),
    cancelRequestedAt: tstz("cancel_requested_at"),
    pauseRequestedAt: tstz("pause_requested_at"),
    transcriptVersion: integer("transcript_version").notNull().default(0),
    createdAt: tstz("created_at").notNull().defaultNow(),
    startedAt: tstz("started_at"),
    endedAt: tstz("ended_at"),
    deleteAfter: tstz("delete_after"),
  },
  (t) => [
    index("executions_owner_created_idx").on(t.ownerId, t.createdAt),
    index("executions_agent_idx").on(t.agentId),
    index("executions_state_idx").on(t.state),
    check("executions_state_chk", inList(t.state, EXECUTION_STATES)),
    check("executions_activity_chk", inList(t.activity, ACTIVITIES)),
    check("executions_task_chk", sql`char_length(${t.task}) BETWEEN 1 AND 20000`),
  ],
);

/** Insert-only: a trigger rejects UPDATE (see the custom migration). */
export const executionEvents = nexus.table(
  "execution_events",
  {
    id: uuid("id").primaryKey(),
    executionId: uuid("execution_id").notNull().references(() => executions.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    at: tstz("at").notNull().defaultNow(),
    actor: text("actor").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    stepId: uuid("step_id"),
    toolInvocationId: uuid("tool_invocation_id"),
    resourceId: uuid("resource_id"),
    visualCaptureId: uuid("visual_capture_id"),
    approvalRequestId: uuid("approval_request_id"),
    traceId: text("trace_id"),
  },
  (t) => [
    unique("execution_events_execution_seq_uq").on(t.executionId, t.seq),
    check("execution_events_actor_chk", inList(t.actor, ACTORS)),
    check("execution_events_seq_chk", sql`${t.seq} > 0`),
  ],
);

/** Append-only checkpoint: `version` must equal `executions.transcript_version + 1`. */
export const transcriptEntries = nexus.table(
  "transcript_entries",
  {
    executionId: uuid("execution_id").notNull().references(() => executions.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    role: text("role").notNull(),
    content: jsonb("content").$type<TranscriptBlock[]>().notNull(),
    createdAt: tstz("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.executionId, t.version] }), check("transcript_entries_role_chk", inList(t.role, TRANSCRIPT_ROLES)), check("transcript_entries_version_chk", sql`${t.version} > 0`)],
);

export const executionSteps = nexus.table(
  "execution_steps",
  {
    id: uuid("id").primaryKey(),
    executionId: uuid("execution_id").notNull().references(() => executions.id, { onDelete: "cascade" }),
    index: integer("index").notNull(),
    status: text("status").notNull().default("running"),
    modelId: text("model_id").notNull(),
    providerKind: text("provider_kind").notNull(),
    stopReason: text("stop_reason"),
    usage: jsonb("usage").$type<Usage>().notNull().default({ inputTokens: 0, outputTokens: 0 }),
    estCostUsd: numeric("est_cost_usd", { precision: 12, scale: 6 }),
    retries: integer("retries").notNull().default(0),
    captureBlobId: uuid("capture_blob_id").references(() => blobs.id, { onDelete: "set null" }),
    startedAt: tstz("started_at").notNull().defaultNow(),
    endedAt: tstz("ended_at"),
  },
  (t) => [unique("execution_steps_execution_index_uq").on(t.executionId, t.index), check("execution_steps_status_chk", inList(t.status, STEP_STATUSES))],
);

export const toolInvocations = nexus.table(
  "tool_invocations",
  {
    id: uuid("id").primaryKey(),
    executionId: uuid("execution_id").notNull().references(() => executions.id, { onDelete: "cascade" }),
    stepId: uuid("step_id").notNull().references(() => executionSteps.id, { onDelete: "cascade" }),
    /** Model-assigned id. */
    toolCallId: text("tool_call_id").notNull(),
    /** `executionId:toolCallId` */
    idempotencyKey: text("idempotency_key").notNull().unique(),
    toolId: uuid("tool_id").references(() => tools.id, { onDelete: "set null" }),
    toolKey: text("tool_key").notNull(),
    resourceId: uuid("resource_id").references(() => resources.id, { onDelete: "set null" }),
    capabilityKey: text("capability_key"),
    /** Redacted and masked per `tools.sensitive_params`. */
    params: jsonb("params").$type<unknown>().notNull(),
    /** Set when params exceed 64 KB (the row then holds a truncated preview). */
    paramsBlobId: uuid("params_blob_id").references(() => blobs.id, { onDelete: "set null" }),
    decision: text("decision"),
    decisionReason: text("decision_reason"),
    grantId: uuid("grant_id"),
    policyId: uuid("policy_id"),
    approvalRequestId: uuid("approval_request_id"),
    status: text("status").notNull().default("requested"),
    /** Truncated for display (≤ 32 KB). */
    resultSummary: jsonb("result_summary").$type<unknown>(),
    truncated: boolean("truncated").notNull().default(false),
    /** Full output, bounded to 10 MB. */
    resultBlobId: uuid("result_blob_id").references(() => blobs.id, { onDelete: "set null" }),
    error: jsonb("error").$type<{ code: string; message: string }>(),
    safeToRetry: boolean("safe_to_retry").notNull().default(false),
    requestedAt: tstz("requested_at").notNull().defaultNow(),
    startedAt: tstz("started_at"),
    endedAt: tstz("ended_at"),
  },
  (t) => [
    index("tool_invocations_execution_idx").on(t.executionId),
    index("tool_invocations_step_idx").on(t.stepId),
    check("tool_invocations_status_chk", inList(t.status, TOOL_INVOCATION_STATUSES)),
    check("tool_invocations_decision_chk", sql`${t.decision} IS NULL OR ${inList(t.decision, TOOL_DECISIONS)}`),
  ],
);
