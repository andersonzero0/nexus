import type { ApprovalRequest, ClaimBundle, ConversationEvent, Problem, ToolCallResponse } from "@nexus/contracts";
import { createConversation, getConversation, revokeGrant, sendMessage, sendMessageRaw, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { startDesktopFixture, type DesktopFixture } from "../helpers/desktop-fixture.js";

let t: ConversationHarness;
let fx: DesktopFixture;
beforeAll(async () => {
  t = await startConversationHarness();
  fx = await startDesktopFixture(t, "lifecycle-env");
}, 240_000);
afterAll(async () => {
  await (fx as DesktopFixture | undefined)?.stop();
  await (t as ConversationHarness | undefined)?.stop();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const events = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload, turn_id AS \"turnId\" FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;
const patchAgent = async (agentId: string, body: Record<string, unknown>): Promise<void> => {
  const current = (await t.c.get<{ version: number }>(`/agents/${agentId}`)).body;
  const r = await t.c.patch(`/agents/${agentId}`, { ifVersion: current.version, ...body });
  expect(r.status, r.text).toBe(200);
};

describe("agent edits between replies produce a note, never values (FR-020, R13)", () => {
  it("instructions changed → agent_changed note before the next turn.started, with the aspect only", async () => {
    const agent = await t.agent({ instructions: "SECRET-INSTRUCTIONS-A" });
    const conv = await createConversation(t.c, agent.id, "script:chat-basic one");
    await waitForIdle(t.c, conv.conversation.id);
    await patchAgent(agent.id, { instructions: "SECRET-INSTRUCTIONS-B" });
    await sendMessage(t.c, conv.conversation.id, "two");
    await waitForIdle(t.c, conv.conversation.id);
    const ev = await events(conv.conversation.id);
    const noteAt = ev.findIndex((e) => e.type === "note.added" && (e.payload as { kind: string }).kind === "agent_changed");
    expect(noteAt).toBeGreaterThan(-1);
    expect(ev[noteAt]?.payload).toEqual({ kind: "agent_changed", aspects: ["instructions"] });
    const startedAfter = ev.findIndex((e, i) => i > noteAt && e.type === "turn.started");
    expect(startedAfter).toBe(noteAt + 1);
    expect(JSON.stringify(ev)).not.toContain("SECRET-INSTRUCTIONS");
    // no change → no note
    await sendMessage(t.c, conv.conversation.id, "three");
    await waitForIdle(t.c, conv.conversation.id);
    expect((await events(conv.conversation.id)).filter((e) => e.type === "note.added")).toHaveLength(1);
  });

  it("a grant change (no agent version bump, F5) is detected through the grants digest", async () => {
    const agent = await fx.agent(["clock.now"]);
    const conv = await createConversation(t.c, agent.id, "script:chat-basic one");
    await waitForIdle(t.c, conv.conversation.id);
    const grants = (await t.h.sql.query<{ id: string }>("SELECT id FROM nexus.permission_grants WHERE agent_id = $1 AND revoked_at IS NULL", [agent.id])).rows;
    await revokeGrant(t.h.sql, grants[0]?.id ?? "");
    await sendMessage(t.c, conv.conversation.id, "two");
    await waitForIdle(t.c, conv.conversation.id);
    const note = (await events(conv.conversation.id)).find((e) => e.type === "note.added" && (e.payload as { kind: string }).kind === "agent_changed");
    expect(note?.payload).toEqual({ kind: "agent_changed", aspects: ["grants"] });
  });

  it("a tool added or removed is the `tools` aspect; model/limits changes are listed together", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const conv = await createConversation(t.c, agent.id, "script:chat-basic one");
    await waitForIdle(t.c, conv.conversation.id);
    await patchAgent(agent.id, { toolKeys: ["clock.now"], limits: { maxSteps: 7 } });
    await sendMessage(t.c, conv.conversation.id, "two");
    await waitForIdle(t.c, conv.conversation.id);
    const note = (await events(conv.conversation.id)).find((e) => e.type === "note.added");
    expect((note?.payload as { aspects: string[] }).aspects).toEqual(expect.arrayContaining(["tools", "limits"]));
  });
});

describe("a running turn keeps its starting configuration, also across a resume (R13)", () => {
  it("edit instructions and remove a tool while a call waits for approval: the continue claim still carries the starting setup, and the removed tool is denied", async () => {
    await t.stopRuntime(); // play the runner by hand so the claims can be inspected
    const policy = await t.c.post<{ id: string }>("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true });
    try {
      const agent = await fx.agent(["desktop.mouse", "clock.now", "calculator.evaluate"], { instructions: "STARTING-INSTRUCTIONS" });
      const conv = await createConversation(t.c, agent.id, "script:chat-approval go");
      const turnId = conv.turn.id;
      const first = await t.h.internal<ClaimBundle>("POST", `/executions/${turnId}/claim`, { runnerId: "frozen-1", jobKind: "start" }, t.h.runtimeToken);
      // the agent's own instructions are the frozen ones; the platform may add where the agent works after them (not part of what the owner edits)
      expect(first.body.agent.instructions.endsWith("STARTING-INSTRUCTIONS")).toBe(true);
      expect(first.body.tools.map((x) => x.key).sort()).toEqual(["calculator.evaluate", "clock.now", "desktop.mouse", "output.read"]);
      const tok1 = first.body.executionToken;
      const step = await t.h.internal<{ stepId: string }>("POST", `/executions/${turnId}/steps`, { index: 0, modelId: "scripted-1" }, tok1);
      await t.h.internal("POST", `/executions/${turnId}/steps/${step.body.stepId}/complete`, { stopReason: "tool_use", modelIdUsed: "scripted-1", usage: { inputTokens: 5, outputTokens: 1 } }, tok1);
      await t.h.internal("POST", `/executions/${turnId}/transcript`, { expectedVersion: 1, entries: [{ role: "assistant", content: [{ type: "tool_call", id: "c1", name: "desktop.mouse", input: { action: "click", x: 1, y: 1 } }] }] }, tok1);
      const parked = (await t.h.internal<ToolCallResponse>("POST", `/executions/${turnId}/tool-calls`, { idempotencyKey: `${turnId}:c1`, stepId: step.body.stepId, toolCallId: "c1", toolKey: "desktop.mouse", input: { action: "click", x: 1, y: 1 } }, tok1)).body;
      expect(parked.status).toBe("pending_approval");
      await t.h.internal("POST", `/executions/${turnId}/finish`, { outcome: "suspended", reason: "approval_pending" }, tok1);

      // while the reply waits the owner edits the agent: new instructions, a tool removed, another added
      await patchAgent(agent.id, { instructions: "CHANGED-INSTRUCTIONS", toolKeys: ["desktop.mouse", "clock.now"] });
      const req = (await t.c.get<ApprovalRequest[]>(`/approvals?status=pending&executionId=${turnId}`)).body[0];
      expect((await t.c.post(`/approvals/${req?.id ?? ""}/approve`, {})).status).toBe(200);

      const second = await t.h.internal<ClaimBundle>("POST", `/executions/${turnId}/claim`, { runnerId: "frozen-2", jobKind: "continue" }, t.h.runtimeToken);
      expect(second.status).toBe(200);
      expect(second.body.agent.instructions.endsWith("STARTING-INSTRUCTIONS")).toBe(true);
      expect(second.body.agent.instructions).not.toContain("CHANGED-INSTRUCTIONS");
      expect(second.body.tools.map((x) => x.key).sort()).toEqual(["clock.now", "desktop.mouse", "output.read"]); // can only shrink from the frozen list
      // the gateway, not the manifest, is the authority: the removed tool is denied
      const tok2 = second.body.executionToken;
      const denied = (await t.h.internal<ToolCallResponse>("POST", `/executions/${turnId}/tool-calls`, { idempotencyKey: `${turnId}:c2`, stepId: step.body.stepId, toolCallId: "c2", toolKey: "calculator.evaluate", input: { expression: "1+1" } }, tok2)).body;
      expect(denied.status).toBe("denied");
      await t.h.internal("POST", `/executions/${turnId}/finish`, { outcome: "cancelled" }, tok2);
      // the NEXT reply shows the "agent changed" note and uses the new setup
      t.startRuntime();
      await sendMessage(t.c, conv.conversation.id, "next");
      await waitForIdle(t.c, conv.conversation.id, 30_000);
      const note = (await events(conv.conversation.id)).filter((e) => e.type === "note.added" && (e.payload as { kind: string }).kind === "agent_changed").at(-1);
      expect((note?.payload as { aspects: string[] }).aspects).toEqual(expect.arrayContaining(["instructions", "tools"]));
    } finally {
      await t.c.delete(`/approval-policies/${policy.body.id}`);
      t.startRuntime();
    }
  });
});

describe("disabled and deleted agents (FR-021)", () => {
  it("a disabled agent refuses sends with the task code while its last reply finishes", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    await sleep(100);
    expect((await t.c.post(`/agents/${agent.id}/disable`, { runningExecutions: "let_finish" })).status).toBe(200);
    const refused = await sendMessageRaw(t.c, conv.conversation.id, "too late");
    expect(refused.status).toBe(422);
    expect((refused.body as unknown as Problem).code).toBe("AGENT_DISABLED");
    await waitForIdle(t.c, conv.conversation.id, 30_000);
    expect((await getConversation(t.c, conv.conversation.id)).status).toBe("idle");
  });

  it("deleting the agent cancels its active turns, discards pending messages (kept visible), closes the conversation and keeps it readable", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
    // past the first step boundary (a slow machine must not let the message be delivered there): the message then waits for the next one
    for (let i = 0; i < 200; i++) {
      const n = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.execution_steps WHERE execution_id = $1", [conv.turn.id])).rows[0]?.n);
      if (n >= 1) break;
      await sleep(25);
    }
    await sendMessage(t.c, conv.conversation.id, "I will never be delivered");
    const del = await t.c.delete(`/agents/${agent.id}`);
    expect(del.status, del.text).toBe(204);
    for (let i = 0; i < 100; i++) {
      const s = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [conv.turn.id])).rows[0]?.state;
      if (s === "cancelled") break;
      await sleep(100);
    }
    expect((await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [conv.turn.id])).rows[0]?.state).toBe("cancelled");
    const ev = await events(conv.conversation.id);
    expect(ev.find((e) => e.type === "messages.discarded")?.payload).toMatchObject({ reason: "agent_deleted" });
    expect(ev.some((e) => e.type === "conversation.closed")).toBe(true);
    expect(ev.find((e) => e.type === "message.accepted" && (e.payload as { text: string }).text === "I will never be delivered")).toBeDefined(); // the text is still there to show
    const detail = await getConversation(t.c, conv.conversation.id);
    expect(detail).toMatchObject({ status: "closed", canSend: false, sendBlockedReason: { code: "AGENT_DELETED" }, activeTurn: null, pending: [], agent: { deleted: true } });
    const refused = await sendMessageRaw(t.c, conv.conversation.id, "anyone there?");
    expect(refused.status).toBe(409);
    expect((refused.body as unknown as Problem).code).toBe("AGENT_DELETED");
    expect((await t.c.post<Problem>(`/agents/${agent.id}/conversations`, { text: "hi", clientMessageId: crypto.randomUUID() })).status).toBeGreaterThanOrEqual(400);
    // still listed and readable
    const list = await t.c.get<{ items: Array<{ id: string; status: string }> }>(`/agents/${agent.id}/conversations`);
    expect(list.body.items.find((c) => c.id === conv.conversation.id)?.status).toBe("closed");
    expect((await t.c.get(`/conversations/${conv.conversation.id}/turns`)).status).toBe(200);
  });

  it("deleting the agent with its history removes the conversations too", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    await waitForIdle(t.c, conv.conversation.id);
    expect((await t.c.delete(`/agents/${agent.id}?deleteHistory=true`)).status).toBe(204);
    expect((await t.c.get(`/conversations/${conv.conversation.id}`)).status).toBe(404);
    expect(Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.conversations WHERE agent_id = $1", [agent.id])).rows[0]?.n)).toBe(0);
  });

  it("permissions reduced after a tool-using reply: its past tool entries stay visible", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const conv = await createConversation(t.c, agent.id, "script:chat-tool go");
    await waitForIdle(t.c, conv.conversation.id);
    await patchAgent(agent.id, { toolKeys: ["calculator.evaluate"] });
    const turns = (await t.c.get<{ turns: Array<{ usedTools: boolean; events: Array<{ type: string }> }> }>(`/conversations/${conv.conversation.id}/turns`)).body.turns;
    expect(turns[0]?.usedTools).toBe(true);
    expect(turns[0]?.events.some((e) => e.type === "tool.succeeded")).toBe(true);
  });
});

