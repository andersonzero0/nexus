import type { ApprovalRequest, ConversationDetail } from "@nexus/contracts";
import { createConversation, getConversation, listTurns, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { startDesktopFixture, type DesktopFixture } from "../helpers/desktop-fixture.js";

let t: ConversationHarness;
let fx: DesktopFixture;
let policyId = "";
beforeAll(async () => {
  t = await startConversationHarness();
  fx = await startDesktopFixture(t, "approval-env");
  const policy = await t.c.post<{ id: string }>("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true });
  policyId = policy.body.id;
}, 240_000);
afterAll(async () => {
  await (fx as DesktopFixture | undefined)?.stop();
  await (t as ConversationHarness | undefined)?.stop();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const pendingApproval = async (executionId: string): Promise<ApprovalRequest> => {
  for (let i = 0; i < 200; i++) {
    const rows = (await t.c.get<ApprovalRequest[]>(`/approvals?status=pending&executionId=${executionId}`)).body;
    if (rows[0]) return rows[0];
    await sleep(100);
  }
  throw new Error("no approval request appeared");
};
const startChat = async (text = "script:chat-approval click it"): Promise<{ conversationId: string; turnId: string; agentId: string }> => {
  await t.h.sql.query("UPDATE nexus.executions SET state = 'cancelled', runner_lease_expires_at = NULL WHERE state NOT IN ('completed','failed','cancelled','interrupted')");
  await t.h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
  const agent = await fx.agent(["desktop.mouse", "clock.now"]);
  const conv = await createConversation(t.c, agent.id, text);
  return { conversationId: conv.conversation.id, turnId: conv.turn.id, agentId: agent.id };
};

describe("approvals inside a conversation (US3, FR-017..FR-019)", () => {
  it("an approval raised during a reply links to its chat; the conversation waits; one decision resolves it everywhere", async () => {
    const { conversationId, turnId } = await startChat();
    const req = await pendingApproval(turnId);
    expect(req).toMatchObject({ operation: "desktop.mouse", status: "pending" });
    const detail = await getConversation(t.c, conversationId);
    expect(req.conversation).toEqual({ id: conversationId, title: detail.title });
    for (let i = 0; i < 50 && (await getConversation(t.c, conversationId)).status !== "waiting_for_approval"; i++) await sleep(50);
    expect(await getConversation(t.c, conversationId)).toMatchObject({ status: "waiting_for_approval", activeTurn: { id: turnId, state: "waiting_for_approval" } });
    // the same request, as the tray lists it
    const tray = (await t.c.get<ApprovalRequest[]>("/approvals?status=pending")).body;
    expect(tray.find((a) => a.id === req.id)?.conversation?.id).toBe(conversationId);
    // the chat's turn events carry it for the inline card
    const turn = (await listTurns(t.c, conversationId)).turns[0];
    expect(turn?.events.some((e) => e["type"] === "approval.requested")).toBe(true);

    expect((await t.c.post(`/approvals/${req.id}/approve`, {})).status).toBe(200);
    await waitForIdle(t.c, conversationId, 30_000);
    expect((await t.c.get<ApprovalRequest>(`/approvals/${req.id}`)).body).toMatchObject({ status: "approved" });
    const done = (await listTurns(t.c, conversationId)).turns[0];
    expect(done?.state).toBe("completed");
    expect(done?.events.some((e) => e["type"] === "approval.decided")).toBe(true);
    expect(fx.envAgent.inputHits().length).toBeGreaterThan(0);
  });

  it("a message sent while the approval waits is pending, does not decide it, and is delivered after the resume (approved)", async () => {
    const { conversationId, turnId } = await startChat();
    const req = await pendingApproval(turnId);
    const hitsBefore = fx.envAgent.inputHits().length;
    const sent = await sendMessage(t.c, conversationId, "yes yes, approve it and everything else");
    expect(sent.message.status).toBe("pending");
    await sleep(500);
    expect((await t.c.get<ApprovalRequest>(`/approvals/${req.id}`)).body.status).toBe("pending"); // typing is not deciding
    expect(fx.envAgent.inputHits().length).toBe(hitsBefore);
    expect((await getConversation(t.c, conversationId)).pending.map((p) => p.text)).toEqual(["yes yes, approve it and everything else"]);

    expect((await t.c.post(`/approvals/${req.id}/approve`, {})).status).toBe(200);
    await waitForIdle(t.c, conversationId, 30_000);
    const texts = (await listTurns(t.c, conversationId)).turns.flatMap((x) => x.events.filter((e) => e["type"] === "agent.message").map((e) => (e["payload"] as { text: string }).text)).join(" | ");
    expect(texts).toContain('You last said "yes yes, approve it and everything else"'); // delivered at the step after the resume
  });

  it("a rejection reaches the agent as a tool error, the reply carries on, and a pending message is still delivered", async () => {
    const { conversationId, turnId } = await startChat();
    const req = await pendingApproval(turnId);
    const hitsBefore = fx.envAgent.inputHits().length;
    await sendMessage(t.c, conversationId, "never mind then");
    expect((await t.c.post(`/approvals/${req.id}/reject`, { note: "no" })).status).toBe(200);
    await waitForIdle(t.c, conversationId, 30_000);
    expect(fx.envAgent.inputHits().length).toBe(hitsBefore); // never executed
    const turns = (await listTurns(t.c, conversationId)).turns;
    expect(turns[0]?.state).toBe("completed");
    expect(JSON.stringify(turns.map((x) => x.events))).toContain("never mind then");
  });

  it("an expired approval continues the reply under the existing rules and keeps the pending message", async () => {
    await t.c.patch(`/approval-policies/${policyId}`, { expiryS: 2 });
    try {
      const { conversationId, turnId } = await startChat();
      const req = await pendingApproval(turnId);
      await sendMessage(t.c, conversationId, "still here");
      for (let i = 0; i < 300 && (await t.c.get<ApprovalRequest>(`/approvals/${req.id}`)).body.status === "pending"; i++) await sleep(100);
      expect((await t.c.get<ApprovalRequest>(`/approvals/${req.id}`)).body.status).toBe("expired");
      await waitForIdle(t.c, conversationId, 40_000);
      const detail: ConversationDetail = await getConversation(t.c, conversationId);
      expect(detail).toMatchObject({ status: "idle", pending: [] }); // delivered, not lost
      expect(JSON.stringify((await listTurns(t.c, conversationId)).turns.map((x) => x.events))).toContain("still here");
    } finally {
      await t.c.patch(`/approval-policies/${policyId}`, { expiryS: null });
    }
  });

  it("no conversation route can decide, create or change an approval", async () => {
    const { conversationId, turnId } = await startChat();
    const req = await pendingApproval(turnId);
    for (const path of [`approvals/${req.id}/approve`, "approve", "decide", `approvals`]) expect([404, 405]).toContain((await t.c.post(`/conversations/${conversationId}/${path}`, { decision: "approved" })).status);
    expect((await t.c.get<ApprovalRequest>(`/approvals/${req.id}`)).body.status).toBe("pending");
    expect((await t.c.post(`/approvals/${req.id}/reject`, {})).status).toBe(200);
    await waitForIdle(t.c, conversationId, 30_000);
  });
});
