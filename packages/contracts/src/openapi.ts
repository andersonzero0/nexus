import { z } from "zod";
import { AgentAccessSchema, AgentCreateSchema, AgentDisableSchema, AgentPatchSchema, AgentSchema, AgentSummarySchema, ToolSummarySchema } from "./rest/agents.js";
import { ProblemSchema, pageOf } from "./rest/common.js";
import { ApprovalPolicyCreateSchema, ApprovalPolicyPatchSchema, ApprovalPolicySchema, ApprovalDecisionSchema, ApprovalRequestSchema } from "./rest/approvals.js";
import { GrantCreateSchema, GrantPatchSchema, GrantSchema } from "./rest/grants.js";
import { MemoryItemSchema } from "./rest/memory.js";
import {
  CancelResultSchema,
  PauseResultSchema,
  ExecutionDetailSchema,
  ExecutionStepSchema,
  ExecutionSubmitSchema,
  ExecutionSubmittedSchema,
  ExecutionSummarySchema,
  ModelCaptureSchema,
  ToolInvocationSchema,
  ToolOutputSchema,
} from "./rest/executions.js";
import { RunPromptRecordSchema } from "./rest/prompt.js";
import { LabelCreateSchema, LabelViewSchema, QualityViewSchema } from "./rest/quality.js";
import { AuditRecordSchema } from "./rest/audit.js";
import { DashboardSchema } from "./rest/dashboard.js";
import { HostFolderCreateSchema, HostOverviewSchema, HostResourceSchema, HostRevokeResultSchema, HostTerminalCreateSchema } from "./rest/host.js";
import {
  ModelCatalogEntrySchema,
  PricingPatchSchema,
  ProviderCreateSchema,
  ProviderCredentialSchema,
  ProviderDeleteResultSchema,
  ProviderPatchSchema,
} from "./rest/providers.js";
import { ExecutionEventSchema } from "./ws/events.js";
import { ConversationEventSchema } from "./ws/conversation-events.js";
import {
  ConversationDetailSchema, ConversationListSchema, ConversationPatchSchema, ConversationSummarySchema, CreateConversationBodySchema, CreateConversationResponseSchema,
  HandoffConfirmBodySchema, HandoffConfirmResponseSchema, HandoffCreateBodySchema, HandoffSchema, ResumeConversationResponseSchema, SendMessageBodySchema,
  SendMessageResponseSchema, StopConversationResponseSchema, TurnsPageSchema,
} from "./rest/conversations.js";
import { HistoryPageSchema } from "./rest/history.js";

export interface RestOperation {
  readonly method: "get" | "post" | "patch" | "delete";
  /** OpenAPI path template, relative to `/api`. */
  readonly path: string;
  readonly tag: string;
  readonly summary: string;
  readonly body?: z.ZodType;
  readonly response?: { readonly status: number; readonly schema: z.ZodType };
}

const noContent = (status = 204): { readonly status: number; readonly schema: z.ZodType } => ({ status, schema: z.never() });

/** Spec 003 (agent conversations, contracts/rest-api.md). */
const CONVERSATION_OPERATIONS: readonly RestOperation[] = [
  { method: "get", path: "/conversations", tag: "conversations", summary: "List the owner's conversations over all agents, newest activity first (archived=false|true, cursor paged)", response: { status: 200, schema: ConversationListSchema } },
  { method: "get", path: "/agents/{agentId}/conversations", tag: "conversations", summary: "List an agent's conversations, newest activity first (archived=false|true)", response: { status: 200, schema: ConversationListSchema } },
  { method: "post", path: "/agents/{agentId}/conversations", tag: "conversations", summary: "Start a conversation with its first message (same refusals as a send)", body: CreateConversationBodySchema, response: { status: 201, schema: CreateConversationResponseSchema } },
  { method: "get", path: "/conversations/{id}", tag: "conversations", summary: "Conversation detail: status, meter, pending messages, canSend", response: { status: 200, schema: ConversationDetailSchema } },
  { method: "patch", path: "/conversations/{id}", tag: "conversations", summary: "Rename and/or archive a conversation", body: ConversationPatchSchema, response: { status: 200, schema: ConversationSummarySchema } },
  { method: "delete", path: "/conversations/{id}", tag: "conversations", summary: "Delete a conversation and its turns (409 while a turn is active or a handoff generates)", response: noContent() },
  { method: "post", path: "/conversations/{id}/messages", tag: "conversations", summary: "Send a message (pending while a turn works; idempotent by clientMessageId)", body: SendMessageBodySchema, response: { status: 202, schema: SendMessageResponseSchema } },
  { method: "post", path: "/conversations/{id}/stop", tag: "conversations", summary: "Stop: discard pending messages and cancel the active turn (idempotent)", response: { status: 200, schema: StopConversationResponseSchema } },
  { method: "post", path: "/conversations/{id}/resume", tag: "conversations", summary: "Start a turn with the pending messages after a blocked hand-over", response: { status: 202, schema: ResumeConversationResponseSchema } },
  { method: "get", path: "/conversations/{id}/turns", tag: "conversations", summary: "Turns, newest first (before=<turnNumber>&limit=10)", response: { status: 200, schema: TurnsPageSchema } },
  { method: "get", path: "/conversations/{id}/events", tag: "conversations", summary: "Conversation events after a sequence number (backfill)", response: { status: 200, schema: z.array(ConversationEventSchema) } },
  { method: "post", path: "/conversations/{id}/handoffs", tag: "conversations", summary: "Start a handoff note (agent writes it, or manual)", body: HandoffCreateBodySchema, response: { status: 202, schema: HandoffSchema } },
  { method: "get", path: "/conversations/{id}/handoffs/{handoffId}", tag: "conversations", summary: "Get a handoff", response: { status: 200, schema: HandoffSchema } },
  { method: "post", path: "/conversations/{id}/handoffs/{handoffId}/confirm", tag: "conversations", summary: "Confirm the (edited) note: starts a linked new conversation seeded with it", body: HandoffConfirmBodySchema, response: { status: 201, schema: HandoffConfirmResponseSchema } },
  { method: "post", path: "/conversations/{id}/handoffs/{handoffId}/cancel", tag: "conversations", summary: "Cancel a handoff (cancels its turn while generating)", response: { status: 200, schema: HandoffSchema } },
  { method: "get", path: "/history", tag: "history", summary: "Tasks and tool-using conversations, newest first", response: { status: 200, schema: HistoryPageSchema } },
];

/** The US1 REST surface (contracts/rest-api.md). Later stories append their operations here. */
export const REST_OPERATIONS: readonly RestOperation[] = [
  ...CONVERSATION_OPERATIONS,
  { method: "get", path: "/providers", tag: "providers", summary: "List provider credentials", response: { status: 200, schema: z.array(ProviderCredentialSchema) } },
  { method: "post", path: "/providers", tag: "providers", summary: "Add a provider credential (write-only secret)", body: ProviderCreateSchema, response: { status: 201, schema: ProviderCredentialSchema } },
  { method: "patch", path: "/providers/{id}", tag: "providers", summary: "Update a provider credential", body: ProviderPatchSchema, response: { status: 200, schema: ProviderCredentialSchema } },
  { method: "delete", path: "/providers/{id}", tag: "providers", summary: "Delete a provider credential", response: { status: 200, schema: ProviderDeleteResultSchema } },
  { method: "post", path: "/providers/{id}/verify", tag: "providers", summary: "Verify a provider credential", response: { status: 200, schema: ProviderCredentialSchema } },
  { method: "get", path: "/providers/{id}/models", tag: "providers", summary: "List models (refresh=true re-queries the provider)", response: { status: 200, schema: z.array(ModelCatalogEntrySchema) } },
  { method: "patch", path: "/providers/{id}/models/{modelId}/pricing", tag: "providers", summary: "Set model pricing", body: PricingPatchSchema, response: { status: 200, schema: ModelCatalogEntrySchema } },
  { method: "get", path: "/tools", tag: "tools", summary: "Tool catalog", response: { status: 200, schema: z.array(ToolSummarySchema) } },
  { method: "get", path: "/agents", tag: "agents", summary: "List agents", response: { status: 200, schema: z.array(AgentSummarySchema) } },
  { method: "post", path: "/agents", tag: "agents", summary: "Create an agent", body: AgentCreateSchema, response: { status: 201, schema: AgentSchema } },
  { method: "get", path: "/agents/{id}", tag: "agents", summary: "Get an agent", response: { status: 200, schema: AgentSchema } },
  { method: "patch", path: "/agents/{id}", tag: "agents", summary: "Update an agent (ifVersion)", body: AgentPatchSchema, response: { status: 200, schema: AgentSchema } },
  { method: "post", path: "/agents/{id}/enable", tag: "agents", summary: "Enable an agent", response: { status: 200, schema: AgentSchema } },
  { method: "post", path: "/agents/{id}/disable", tag: "agents", summary: "Disable an agent", body: AgentDisableSchema, response: { status: 200, schema: AgentSchema } },
  { method: "delete", path: "/agents/{id}", tag: "agents", summary: "Delete an agent", response: noContent() },
  { method: "get", path: "/agents/{id}/access", tag: "agents", summary: "What this agent can access", response: { status: 200, schema: AgentAccessSchema } },
  { method: "get", path: "/agents/{id}/memory", tag: "agents", summary: "List the agent's persistent memory", response: { status: 200, schema: z.array(MemoryItemSchema) } },
  { method: "delete", path: "/agents/{id}/memory", tag: "agents", summary: "Clear all of the agent's memory", response: noContent() },
  { method: "delete", path: "/agents/{id}/memory/{itemId}", tag: "agents", summary: "Delete one memory item", response: noContent() },
  { method: "post", path: "/agents/{id}/executions", tag: "executions", summary: "Submit a task", body: ExecutionSubmitSchema, response: { status: 202, schema: ExecutionSubmittedSchema } },
  { method: "get", path: "/executions", tag: "executions", summary: "List executions", response: { status: 200, schema: pageOf(ExecutionSummarySchema) } },
  { method: "get", path: "/executions/{id}", tag: "executions", summary: "Execution detail", response: { status: 200, schema: ExecutionDetailSchema } },
  { method: "get", path: "/executions/{id}/prompt", tag: "prompt", summary: "The prompt a run or conversation turn received (404 for runs that started before spec 004)", response: { status: 200, schema: RunPromptRecordSchema } },
  { method: "get", path: "/executions/{id}/labels", tag: "quality", summary: "The owner's labels on a run or turn", response: { status: 200, schema: z.array(LabelViewSchema) } },
  { method: "post", path: "/executions/{id}/labels", tag: "quality", summary: "Label an ended run or turn (idempotent per label)", body: LabelCreateSchema, response: { status: 201, schema: LabelViewSchema } },
  { method: "delete", path: "/executions/{id}/labels/{label}", tag: "quality", summary: "Remove a label", response: { status: 204, schema: z.void() } },
  { method: "get", path: "/agents/{id}/quality", tag: "quality", summary: "Quality signals and labels of an agent per base version and model (from, to = YYYY-MM-DD)", response: { status: 200, schema: QualityViewSchema } },
  { method: "get", path: "/executions/{id}/events", tag: "executions", summary: "Events after a sequence number (backfill)", response: { status: 200, schema: z.array(ExecutionEventSchema) } },
  { method: "get", path: "/executions/{id}/steps", tag: "executions", summary: "Steps", response: { status: 200, schema: z.array(ExecutionStepSchema) } },
  { method: "get", path: "/executions/{id}/tool-invocations", tag: "executions", summary: "Tool invocations", response: { status: 200, schema: z.array(ToolInvocationSchema) } },
  { method: "get", path: "/executions/{id}/tool-invocations/{invId}/output", tag: "executions", summary: "Full bounded output of one tool call (redacted)", response: { status: 200, schema: ToolOutputSchema } },
  { method: "get", path: "/executions/{id}/steps/{stepId}/model-capture", tag: "executions", summary: "Redacted request/response of one model call (404 when disabled or expired)", response: { status: 200, schema: ModelCaptureSchema } },
  { method: "delete", path: "/executions/{id}", tag: "executions", summary: "Delete a finished execution's history (audit records are kept; 409 while it is running)", response: noContent() },
  { method: "get", path: "/host", tag: "host", summary: "Host access: bridge status and the host capabilities the user enabled (empty on a fresh install)", response: { status: 200, schema: HostOverviewSchema } },
  { method: "post", path: "/host/folders", tag: "host", summary: "Enable one host folder (read-only or read-write); audited", body: HostFolderCreateSchema, response: { status: 201, schema: HostResourceSchema } },
  { method: "post", path: "/host/terminal", tag: "host", summary: "Enable a restricted host terminal (allowed commands and working directories); approval required by default", body: HostTerminalCreateSchema, response: { status: 201, schema: HostResourceSchema } },
  { method: "delete", path: "/host/{resourceId}", tag: "host", summary: "Revoke a host capability, effective immediately", response: { status: 200, schema: HostRevokeResultSchema } },
  { method: "get", path: "/dashboard", tag: "dashboard", summary: "Platform state at a glance: agents, executions, environments, resources, approvals, events, metrics", response: { status: 200, schema: DashboardSchema } },
  { method: "get", path: "/audit-records", tag: "audit", summary: "Audit records (action, from, to; cursor pagination)", response: { status: 200, schema: pageOf(AuditRecordSchema) } },
  { method: "get", path: "/grants", tag: "grants", summary: "List grants (agentId, resourceId, toolId, active)", response: { status: 200, schema: z.array(GrantSchema) } },
  { method: "post", path: "/grants", tag: "grants", summary: "Grant an agent access to a resource or tool (audited)", body: GrantCreateSchema, response: { status: 201, schema: GrantSchema } },
  { method: "patch", path: "/grants/{id}", tag: "grants", summary: "Change a grant (revoke + new grant; returns the new grant)", body: GrantPatchSchema, response: { status: 200, schema: GrantSchema } },
  { method: "delete", path: "/grants/{id}", tag: "grants", summary: "Revoke a grant (effective on the next operation)", response: noContent() },
  { method: "post", path: "/executions/{id}/cancel", tag: "executions", summary: "Cancel an execution (idempotent)", response: { status: 202, schema: CancelResultSchema } },
  { method: "post", path: "/executions/{id}/pause", tag: "executions", summary: "Pause at the next step boundary (409 INVALID_TRANSITION / PAUSE_UNSUPPORTED)", response: { status: 202, schema: PauseResultSchema } },
  { method: "post", path: "/executions/{id}/resume", tag: "executions", summary: "Resume a paused execution", response: { status: 202, schema: PauseResultSchema } },
  { method: "get", path: "/approval-policies", tag: "approvals", summary: "List approval policies (defaults included)", response: { status: 200, schema: z.array(ApprovalPolicySchema) } },
  { method: "post", path: "/approval-policies", tag: "approvals", summary: "Create an approval policy (type-wide or resource-specific)", body: ApprovalPolicyCreateSchema, response: { status: 201, schema: ApprovalPolicySchema } },
  { method: "patch", path: "/approval-policies/{id}", tag: "approvals", summary: "Change a policy", body: ApprovalPolicyPatchSchema, response: { status: 200, schema: ApprovalPolicySchema } },
  { method: "delete", path: "/approval-policies/{id}", tag: "approvals", summary: "Delete a policy (a default resets to the catalog default)", response: noContent() },
  { method: "get", path: "/approvals", tag: "approvals", summary: "List approval requests (status, executionId)", response: { status: 200, schema: z.array(ApprovalRequestSchema) } },
  { method: "get", path: "/approvals/{id}", tag: "approvals", summary: "Get an approval request", response: { status: 200, schema: ApprovalRequestSchema } },
  { method: "post", path: "/approvals/{id}/approve", tag: "approvals", summary: "Approve (409 APPROVAL_ALREADY_DECIDED)", body: ApprovalDecisionSchema, response: { status: 200, schema: ApprovalRequestSchema } },
  { method: "post", path: "/approvals/{id}/reject", tag: "approvals", summary: "Reject", body: ApprovalDecisionSchema, response: { status: 200, schema: ApprovalRequestSchema } },
];

type JsonSchemaDoc = Record<string, unknown>;

const toJson = (schema: z.ZodType, io: "input" | "output"): JsonSchemaDoc => {
  const doc = { ...(z.toJSONSchema(schema, { target: "draft-2020-12", io, unrepresentable: "any" }) as JsonSchemaDoc) };
  delete doc["$schema"];
  return doc;
};

/** OpenAPI 3.1 document generated from the Zod contracts (served at `/api/openapi.json`). */
export function buildOpenApi(version = "0.0.0"): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of REST_OPERATIONS) {
    const params = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const responses: Record<string, unknown> = {
      "401": { description: "UNAUTHENTICATED", content: { "application/problem+json": { schema: toJson(ProblemSchema, "output") } } },
      "400": { description: "VALIDATION_FAILED", content: { "application/problem+json": { schema: toJson(ProblemSchema, "output") } } },
    };
    if (op.response) {
      responses[String(op.response.status)] =
        op.response.status === 204 ? { description: "No content" } : { description: "OK", content: { "application/json": { schema: toJson(op.response.schema, "output") } } };
    }
    (paths[op.path] ??= {})[op.method] = {
      tags: [op.tag],
      summary: op.summary,
      ...(params.length > 0 ? { parameters: params } : {}),
      ...(op.body ? { requestBody: { required: true, content: { "application/json": { schema: toJson(op.body, "input") } } } } : {}),
      responses,
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "NEXUS control plane API", version },
    servers: [{ url: "/api" }],
    paths,
  };
}

/** JSON Schema (draft 2020-12) of an operation's success response — used by contract tests to validate real responses. */
export function responseJsonSchema(method: RestOperation["method"], path: string): JsonSchemaDoc | undefined {
  const op = REST_OPERATIONS.find((o) => o.method === method && o.path === path);
  return op?.response && op.response.status !== 204 ? toJson(op.response.schema, "output") : undefined;
}
