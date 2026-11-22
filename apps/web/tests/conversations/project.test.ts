import type { ConversationEvent, ExecutionEvent } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { mergeBySeq, projectChat, type TurnView } from "../../src/features/conversations/model/project";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T1 = U(100);
const T2 = U(200);
const x = (turn: string, seq: number, type: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}): ExecutionEvent =>
  ({ id: U(seq), executionId: turn, seq, at: `2026-01-01T10:00:${String(seq).padStart(2, "0")}.000Z`, actor: "agent", type, payload, ...extra }) as unknown as ExecutionEvent;
const c = (seq: number, type: string, payload: unknown, turnId?: string): ConversationEvent =>
  ({ id: U(900 + seq), conversationId: U(1), seq, at: `2026-01-01T10:00:${String(seq).padStart(2, "0")}.000Z`, actor: "platform", type, payload, ...(turnId ? { turnId } : {}) }) as unknown as ConversationEvent;
const delivered = (turn: string, seq: number, text: string, ordinal: number, stepIndex: number | null = null): ExecutionEvent => x(turn, seq, "conversation.message_delivered", { messageId: U(500 + ordinal), ordinal, text, stepIndex }, { actor: "user" });
const turn = (id: string, number: number, state: TurnView["state"], events: ExecutionEvent[], kind: TurnView["kind"] = "reply"): TurnView => ({ id, number, kind, state, events });
const toolEvents = (t: string, base: number, inv: string, outcome: "succeeded" | "failed" | "denied"): ExecutionEvent[] => [
  x(t, base, "tool.requested", { toolKey: "clock.now", paramsMasked: { timezone: "UTC" } }, { toolInvocationId: inv }),
  x(t, base + 1, "tool.authorized", { decision: "allowed" }, { toolInvocationId: inv }),
  x(t, base + 2, "tool.executing", {}, { toolInvocationId: inv }),
  outcome === "succeeded" ? x(t, base + 3, "tool.succeeded", { durationMs: 12, resultSummary: "12:00", truncated: false }, { toolInvocationId: inv })
  : outcome === "failed" ? x(t, base + 3, "tool.failed", { durationMs: 3, error: { code: "TOOL_ERROR", message: "nope" } }, { toolInvocationId: inv })
  : x(t, base + 3, "tool.denied", { reason: "not allowed", code: "NOT_AUTHORIZED" }, { toolInvocationId: inv }),
];

describe("projectChat", () => {
  it("orders owner message, agent text and tool entries by turn then seq", () => {
    const entries = projectChat({
      turns: [turn(T1, 1, "completed", [delivered(T1, 1, "what time is it?", 1), x(T1, 2, "agent.message", { text: "Let me check." }), ...toolEvents(T1, 3, U(7), "succeeded"), x(T1, 8, "agent.message", { text: "It is noon." })])],
      events: [],
    });
    expect(entries.map((e) => e.kind)).toEqual(["user", "agent", "tool", "agent"]);
    const tool = entries[2];
    expect(tool).toMatchObject({ kind: "tool", toolKey: "clock.now", status: "succeeded", resultSummary: "12:00", durationMs: 12 });
  });

  it("shows each tool status: succeeded, failed, denied, waiting for approval, held, outcome unknown", () => {
    const inv = (n: number): { toolInvocationId: string } => ({ toolInvocationId: U(n) });
    const events: ExecutionEvent[] = [
      ...toolEvents(T1, 1, U(11), "succeeded"),
      ...toolEvents(T1, 10, U(12), "failed"),
      ...toolEvents(T1, 20, U(13), "denied"),
      x(T1, 30, "tool.requested", { toolKey: "desktop.mouse", paramsMasked: {} }, inv(14)),
      x(T1, 31, "approval.requested", { approvalRequestId: U(77), operation: "desktop.mouse", paramsMasked: {} }, inv(14)),
      x(T1, 40, "tool.requested", { toolKey: "desktop.screenshot", paramsMasked: {} }, inv(15)),
      x(T1, 41, "tool.held", { reason: "resource_in_use" }, inv(15)),
      x(T1, 50, "tool.requested", { toolKey: "host_terminal.exec", paramsMasked: {} }, inv(16)),
      x(T1, 51, "tool.executing", {}, inv(16)),
      x(T1, 52, "tool.outcome_unknown", { safeToRetry: false }, inv(16)),
    ];
    const tools = projectChat({ turns: [turn(T1, 1, "running", events)], events: [] }).filter((e) => e.kind === "tool");
    expect(tools.map((t) => (t as { status: string }).status)).toEqual(["succeeded", "failed", "denied", "waiting_for_approval", "held", "outcome_unknown"]);
    expect(tools[2]).toMatchObject({ denyReason: "not allowed" });
    expect(tools[1]).toMatchObject({ error: { code: "TOOL_ERROR" } });
  });

  it("an approved call goes on; the approval entry follows the decision", () => {
    const inv = { toolInvocationId: U(14) };
    const e = projectChat({
      turns: [turn(T1, 1, "running", [
        x(T1, 1, "tool.requested", { toolKey: "desktop.mouse", paramsMasked: {} }, inv),
        x(T1, 2, "approval.requested", { approvalRequestId: U(77), operation: "desktop.mouse", paramsMasked: { x: 1 } }, inv),
        x(T1, 3, "approval.decided", { approvalRequestId: U(77), decision: "approved" }, inv),
      ])],
      events: [],
    });
    expect(e.find((x2) => x2.kind === "approval")).toMatchObject({ status: "approved", operation: "desktop.mouse" });
    expect(e.find((x2) => x2.kind === "tool")).toMatchObject({ status: "running" });
  });

  it("a message injected at step n sits between step n-1's tool entries and step n's text (seq order)", () => {
    const entries = projectChat({
      turns: [turn(T1, 1, "completed", [
        delivered(T1, 1, "go", 1),
        x(T1, 2, "agent.message", { text: "step 0" }),
        ...toolEvents(T1, 3, U(7), "succeeded"),
        delivered(T1, 7, "also check D", 2, 1),
        x(T1, 8, "agent.message", { text: "step 1 sees D" }),
      ])],
      events: [],
    });
    expect(entries.map((e) => (e.kind === "user" ? `user:${e.text}` : e.kind === "agent" ? `agent:${e.text}` : e.kind))).toEqual(["user:go", "agent:step 0", "tool", "user:also check D", "agent:step 1 sees D"]);
    expect(entries[3]).toMatchObject({ kind: "user", stepIndex: 1 });
  });

  it("deduplicates by seq and keeps handoff turns out of the chat", () => {
    const a = [delivered(T1, 1, "hello", 1), x(T1, 2, "agent.message", { text: "hi" })];
    expect(mergeBySeq(a, [a[1] as ExecutionEvent, x(T1, 3, "agent.message", { text: "more" })]).map((e) => e.seq)).toEqual([1, 2, 3]);
    const entries = projectChat({ turns: [turn(T1, 1, "completed", [...a, ...a]), turn(T2, 2, "completed", [x(T2, 1, "agent.message", { text: "a handoff note" })], "handoff")], events: [] });
    expect(entries).toHaveLength(2);
    expect(JSON.stringify(entries)).not.toContain("a handoff note");
  });

  it("places notes: agent changes before their turn, blocks after the turn that ended, handoff_from at the start", () => {
    const entries = projectChat({
      turns: [turn(T1, 1, "completed", [delivered(T1, 1, "one", 1), x(T1, 2, "agent.message", { text: "r1" })]), turn(T2, 2, "completed", [delivered(T2, 1, "two", 2), x(T2, 2, "agent.message", { text: "r2" })])],
      events: [
        c(1, "note.added", { kind: "handoff_from", conversationId: U(5), title: "Old chat" }),
        c(2, "turn.started", { turnId: T1, turnNumber: 1, kind: "reply" }, T1),
        c(3, "note.added", { kind: "continue_blocked", code: "AGENT_DISABLED", message: "The agent is disabled" }),
        c(4, "note.added", { kind: "agent_changed", aspects: ["instructions"] }, T2),
        c(5, "turn.started", { turnId: T2, turnNumber: 2, kind: "reply" }, T2),
      ],
    });
    expect(entries.map((e) => (e.kind === "note" ? `note:${e.note.kind}` : e.kind))).toEqual([
      "note:handoff_from", "user", "agent", "note:continue_blocked", "note:agent_changed", "user", "agent",
    ]);
  });

  it("interruptions: a failed, stopped or interrupted turn ends with its reason; open calls become outcome unknown / cancelled", () => {
    const interrupted = projectChat({
      turns: [turn(T1, 1, "interrupted", [
        delivered(T1, 1, "go", 1),
        x(T1, 2, "tool.requested", { toolKey: "clock.now", paramsMasked: {} }, { toolInvocationId: U(3) }),
        x(T1, 3, "tool.executing", {}, { toolInvocationId: U(3) }),
        x(T1, 4, "execution.error", { code: "INTERRUPTED", message: "Execution interrupted; a tool call's outcome is unknown" }),
      ])],
      events: [],
    });
    expect(interrupted.find((e) => e.kind === "tool")).toMatchObject({ status: "outcome_unknown" });
    expect(interrupted.at(-1)).toMatchObject({ kind: "turn_end", state: "interrupted", code: "INTERRUPTED" });
    const stopped = projectChat({
      turns: [turn(T1, 1, "cancelled", [delivered(T1, 1, "go", 1), x(T1, 2, "tool.requested", { toolKey: "clock.now", paramsMasked: {} }, { toolInvocationId: U(3) })])],
      events: [],
    });
    expect(stopped.find((e) => e.kind === "tool")).toMatchObject({ status: "cancelled" });
    expect(stopped.at(-1)).toMatchObject({ kind: "turn_end", state: "cancelled" });
    const limited = projectChat({ turns: [turn(T1, 1, "failed", [delivered(T1, 1, "go", 1), x(T1, 2, "limit.reached", { limit: "max_steps", value: 50 })])], events: [] });
    expect(limited.at(-1)).toMatchObject({ kind: "turn_end", state: "failed", code: "LIMIT_REACHED" });
  });

  it("messages discarded because the agent was deleted stay visible as not delivered, with their text", () => {
    const entries = projectChat({
      turns: [turn(T1, 1, "cancelled", [delivered(T1, 1, "one", 1)])],
      events: [
        c(1, "message.accepted", { messageId: U(777), ordinal: 2, text: "never delivered", status: "pending" }),
        c(2, "messages.discarded", { messageIds: [U(777)], reason: "agent_deleted" }),
        c(3, "messages.discarded", { messageIds: [U(778)], reason: "stopped" }),
      ],
    });
    expect(entries.filter((e) => e.kind === "not_delivered")).toEqual([expect.objectContaining({ text: "never delivered" })]);
  });
});
