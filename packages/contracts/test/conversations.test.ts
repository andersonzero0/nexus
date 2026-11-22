import { describe, expect, it } from "vitest";
import {
  ClaimBundleSchema, ClientFrameSchema, ContextMeterSchema, ConversationDetailSchema, ConversationEventSchema, ConversationSummarySchema,
  ConversationTurnSchema, ConversationPatchSchema, ErrorCodeSchema, ExecutionEventSchema, ExecutionListQuerySchema, FinishRequestSchema,
  HandoffSchema, HeartbeatResponseSchema, HistoryItemSchema, INTERNAL_ROUTE_ALLOWLIST, InboxRequestSchema, InboxResponseSchema,
  SendMessageBodySchema, StepCompletionSchema, ApprovalRequestSchema, ExecutionDetailSchema, ToolCallResponseSchema,
  ConversationsTopicEventSchema, CONVERSATION_EVENT_TYPES, TopicSchema, CHAT_EVENT_TYPES, EXECUTION_EVENT_TYPES,
} from "../src/index.js";

const id = "0192f0a0-0000-7000-8000-000000000001";
const id2 = "0192f0a0-0000-7000-8000-000000000002";
const at = "2026-11-18T10:00:00.000Z";

const meter = {
  usedTokens: 10, windowTokens: 2000, windowSource: "provider", limitTokens: 2000, share: 0.005, suggestHandoff: false,
  costUsd: 0, costPartial: false, measuredModelId: "scripted-small",
};
const summary = {
  id, agent: { id: id2, name: "A", deleted: false }, title: "hello", titleSource: "auto", status: "idle", archived: false,
  createdAt: at, lastActivityAt: at, pendingCount: 0, meter,
};
const usage = { inputTokens: 1, outputTokens: 2, estCostUsd: null };
const env = { id, conversationId: id2, seq: 1, at, actor: "platform" as const };

describe("conversation REST shapes", () => {
  it("parses a meter, with and without a known window", () => {
    expect(ContextMeterSchema.parse(meter).limitTokens).toBe(2000);
    const unknown = ContextMeterSchema.parse({ ...meter, windowTokens: null, windowSource: null, limitTokens: null, share: null, measuredModelId: null });
    expect(unknown.share).toBeNull();
    expect(() => ContextMeterSchema.parse({ ...meter, limitTokens: 0 })).toThrow();
  });
  it("parses summary, detail and turn", () => {
    expect(ConversationSummarySchema.parse(summary).title).toBe("hello");
    const detail = {
      ...summary, seedNote: null, continuesFrom: null, continuedBy: null, activeTurn: { id, number: 1, kind: "reply", state: "running" },
      pending: [{ id: id2, ordinal: 2, text: "x", createdAt: at }], canSend: true, sendBlockedReason: null, lastSeq: 3, handoff: null,
    };
    expect(ConversationDetailSchema.parse(detail).pending).toHaveLength(1);
    expect(ConversationDetailSchema.parse({ ...detail, canSend: false, sendBlockedReason: { code: "AGENT_DELETED", message: "gone" } }).canSend).toBe(false);
    const turn = { id, number: 1, kind: "reply", state: "completed", usedTools: true, excludedFromContext: false, createdAt: at, endedAt: at, usage, lastSeq: 4, events: [] };
    expect(ConversationTurnSchema.parse(turn).usedTools).toBe(true);
  });
  it("parses handoffs", () => {
    const h = { id, mode: "agent", status: "generating", draft: null, error: null, turnId: id2, toConversationId: null, createdAt: at };
    expect(HandoffSchema.parse(h).status).toBe("generating");
    expect(() => HandoffSchema.parse({ ...h, status: "done" })).toThrow();
  });
  it("validates the send and patch bodies", () => {
    expect(SendMessageBodySchema.parse({ text: "  hi  ", clientMessageId: id }).text).toBe("hi");
    expect(() => SendMessageBodySchema.parse({ text: "   ", clientMessageId: id })).toThrow();
    expect(() => SendMessageBodySchema.parse({ text: "x".repeat(20_001), clientMessageId: id })).toThrow();
    expect(() => SendMessageBodySchema.parse({ text: "x", clientMessageId: "nope" })).toThrow();
    expect(() => SendMessageBodySchema.parse({ text: "x", clientMessageId: id, extra: 1 })).toThrow();
    expect(ConversationPatchSchema.parse({ title: " t " }).title).toBe("t");
    expect(() => ConversationPatchSchema.parse({ title: "x".repeat(121) })).toThrow();
    expect(() => ConversationPatchSchema.parse({})).toThrow();
  });
  it("parses history items of both kinds", () => {
    const exec = { id, agent: { id: id2, name: "A" }, task: "t", state: "completed", activity: "finished", startedAt: at, endedAt: at, createdAt: at, durationMs: 1, estCostUsd: 0 };
    expect(HistoryItemSchema.parse({ kind: "execution", sortAt: at, execution: exec }).kind).toBe("execution");
    const conv = { id, title: "c", agent: { id: id2, name: "A" }, toolTurns: 2, lastToolTurnAt: at, costUsd: 0.1, costPartial: false, replies: [{ id, number: 1, state: "completed", createdAt: at, endedAt: null, task: "t" }] };
    expect(HistoryItemSchema.parse({ kind: "conversation", sortAt: at, conversation: conv }).kind).toBe("conversation");
    expect(() => HistoryItemSchema.parse({ kind: "conversation", sortAt: at, conversation: { ...conv, toolTurns: 0 } })).toThrow();
  });
});

describe("conversation events", () => {
  const samples: Record<string, unknown> = {
    "conversation.created": { title: "t", agentId: id, continuesFromId: id2 },
    "conversation.updated": { title: "t", titleSource: "owner", archived: true },
    "message.accepted": { messageId: id, ordinal: 1, text: "x", status: "pending" },
    "message.delivered": { messageIds: [id], turnId: id2, stepIndex: null },
    "messages.discarded": { messageIds: [id], reason: "stopped" },
    "turn.started": { turnId: id, turnNumber: 1, kind: "reply" },
    "turn.ended": { turnId: id, state: "failed", usedTools: false, error: { code: "LIMIT_REACHED", message: "m" } },
    "turn.rejected": { turnId: id, messageIds: [id2], code: "CONTEXT_WINDOW_EXCEEDED" },
    "note.added": { kind: "agent_changed", aspects: ["instructions"] },
    "meter.changed": meter,
    "handoff.changed": { id, mode: "agent", status: "generating", draft: null, error: null, turnId: null, toConversationId: null, createdAt: at },
    "conversation.closed": { reason: "agent_deleted" },
  };
  it("covers every catalog type exactly", () => {
    expect([...CONVERSATION_EVENT_TYPES].sort()).toEqual(Object.keys(samples).sort());
  });
  for (const [type, payload] of Object.entries(samples)) {
    it(`parses ${type}`, () => {
      expect(ConversationEventSchema.parse({ ...env, type, payload }).type).toBe(type);
    });
  }
  it("parses every note kind and rejects empty aspects", () => {
    for (const note of [
      { kind: "continue_blocked", code: "AGENT_DISABLED", message: "m" },
      { kind: "handoff_to", conversationId: id, title: "t" },
      { kind: "handoff_from", conversationId: id, title: "t" },
    ]) expect(ConversationEventSchema.parse({ ...env, type: "note.added", payload: note }).type).toBe("note.added");
    expect(() => ConversationEventSchema.parse({ ...env, type: "note.added", payload: { kind: "agent_changed", aspects: [] } })).toThrow();
  });
  it("rejects unknown types, a zero seq and a bad reason", () => {
    expect(() => ConversationEventSchema.parse({ ...env, type: "nope", payload: {} })).toThrow();
    expect(() => ConversationEventSchema.parse({ ...env, seq: 0, type: "conversation.closed", payload: { reason: "agent_deleted" } })).toThrow();
    expect(() => ConversationEventSchema.parse({ ...env, type: "messages.discarded", payload: { messageIds: [id], reason: "x" } })).toThrow();
  });
  it("parses the static topic deltas", () => {
    expect(ConversationsTopicEventSchema.parse({ type: "conversation.summary_changed", conversation: summary }).type).toBe("conversation.summary_changed");
    expect(ConversationsTopicEventSchema.parse({ type: "conversation.removed", conversationId: id, agentId: id2 }).type).toBe("conversation.removed");
  });
  it("accepts the new topics and rejects a malformed conversation topic", () => {
    expect(TopicSchema.parse(`conversation:${id}`)).toBe(`conversation:${id}`);
    expect(TopicSchema.parse("conversations")).toBe("conversations");
    expect(() => TopicSchema.parse("conversation:nope")).toThrow();
    expect(ClientFrameSchema.parse({ op: "subscribe", id: "1", topic: `conversation:${id}`, afterSeq: 3 }).op).toBe("subscribe");
  });
});

describe("execution event and internal contract additions", () => {
  it("parses conversation.message_delivered and tool.held resource_in_use", () => {
    const base = { id, executionId: id2, seq: 1, at, actor: "user" as const };
    expect(ExecutionEventSchema.parse({ ...base, type: "conversation.message_delivered", payload: { messageId: id, ordinal: 1, text: "x", stepIndex: null } }).type).toBe("conversation.message_delivered");
    expect(ExecutionEventSchema.parse({ ...base, actor: "platform", type: "tool.held", payload: { reason: "resource_in_use" } }).type).toBe("tool.held");
    expect(EXECUTION_EVENT_TYPES).toContain("conversation.message_delivered");
  });
  it("every chat-relevant event type exists in the execution catalog", () => {
    for (const t of CHAT_EVENT_TYPES) expect(EXECUTION_EVENT_TYPES as readonly string[], t).toContain(t);
  });
  it("parses the held response with resource_in_use", () => {
    expect(ToolCallResponseSchema.parse({ status: "held", invocationId: id, reason: "resource_in_use", retryAfterMs: 5 }).status).toBe("held");
  });
  it("parses the inbox request and response; the route is allowlisted", () => {
    expect(InboxRequestSchema.parse({ expectedVersion: 3, stepIndex: 2 }).stepIndex).toBe(2);
    expect(InboxResponseSchema.parse({ version: 4, entries: [{ role: "user", content: [{ type: "text", text: "x" }] }], delivered: 1 }).delivered).toBe(1);
    expect(() => InboxRequestSchema.parse({ expectedVersion: -1, stepIndex: 0 })).toThrow();
    expect(INTERNAL_ROUTE_ALLOWLIST).toContain("POST /executions/:id/inbox");
  });
  it("heartbeat inbox is optional (absent = 0)", () => {
    const hb = { leaseExpiresAt: "2026-11-18T10:00:00.000Z", controls: { cancel: false, pause: false }, limits: { stepsLeft: 1, secondsLeft: 1 } };
    expect(HeartbeatResponseSchema.parse(hb).inbox).toBeUndefined();
    expect(HeartbeatResponseSchema.parse({ ...hb, inbox: { pending: 2 } }).inbox?.pending).toBe(2);
  });
  const claim = {
    execution: { id, task: "t", limits: {}, transcriptVersion: 0 },
    agent: { id, name: "A", instructions: "i", memoryItems: [] },
    model: { providerKind: "scripted", modelId: "scripted-1", settings: {}, captureEnabled: false },
    tools: [], transcript: [], executionToken: "x".repeat(20), leaseTtlS: 30,
  };
  it("claim bundles parse with and without conversation fields", () => {
    const task = ClaimBundleSchema.parse(claim);
    expect(task.execution.conversation).toBeUndefined();
    const turn = ClaimBundleSchema.parse({
      ...claim,
      execution: { ...claim.execution, conversation: { id: id2, turnNumber: 2, kind: "reply" } },
      model: { ...claim.model, contextWindow: 4096, contextWindowSource: "assumed_default", tokensPerChar: 0.25 },
    });
    expect(turn.model.contextWindowSource).toBe("assumed_default");
    expect(ClaimBundleSchema.parse({ ...claim, model: { ...claim.model, contextWindow: null, contextWindowSource: null, tokensPerChar: null } }).model.contextWindow).toBeNull();
  });
  it("step completion promptChars and finish error details are optional", () => {
    const sc = { stopReason: "end_turn", modelIdUsed: "m", usage: { inputTokens: 1, outputTokens: 1 } };
    expect(StepCompletionSchema.parse(sc).promptChars).toBeUndefined();
    expect(StepCompletionSchema.parse({ ...sc, promptChars: 900 }).promptChars).toBe(900);
    expect(FinishRequestSchema.parse({ outcome: "failed", error: { code: "X", message: "m" } }).outcome).toBe("failed");
    expect(FinishRequestSchema.parse({ outcome: "failed", error: { code: "CONTEXT_WINDOW_EXCEEDED", message: "m", details: { estimateTokens: 5 } } }).outcome).toBe("failed");
  });
  it("new error codes exist", () => {
    for (const c of ["AGENT_DELETED", "PENDING_QUEUE_FULL", "CONTEXT_WINDOW_EXCEEDED", "PART_OF_CONVERSATION"]) expect(ErrorCodeSchema.parse(c)).toBe(c);
  });
  it("additive REST fields default to the old behaviour", () => {
    expect(ExecutionListQuerySchema.parse({}).kind).toBe("task");
    expect(ExecutionListQuerySchema.parse({ kind: "all" }).kind).toBe("all");
    expect(() => ExecutionListQuerySchema.parse({ kind: "turns" })).toThrow();
    const approval = {
      id, executionId: id2, agent: { id, name: "A" }, resource: null, operation: "o", capabilityKey: "c", paramsMasked: {}, requestedAt: at,
      expiresAt: null, status: "pending", decidedAt: null, decisionNote: null, outcome: null,
    };
    expect(ApprovalRequestSchema.parse(approval).conversation).toBeUndefined();
    expect(ApprovalRequestSchema.parse({ ...approval, conversation: { id, title: "t" } }).conversation?.title).toBe("t");
    expect(ApprovalRequestSchema.parse({ ...approval, conversation: null }).conversation).toBeNull();
    expect(ExecutionDetailSchema.shape.conversation).toBeDefined();
  });
});
