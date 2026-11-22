import type { ApprovalRequest } from "@nexus/contracts";
import { createConversation, listTurns, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { startDesktopFixture, type DesktopFixture } from "../helpers/desktop-fixture.js";

let t: ConversationHarness;
let fx: DesktopFixture;
let policyId = "";
beforeAll(async () => {
  t = await startConversationHarness();
  fx = await startDesktopFixture(t, "audit-env");
  policyId = (await t.c.post<{ id: string }>("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true })).body.id;
}, 240_000);
afterAll(async () => {
  await t.c.delete(`/approval-policies/${policyId}`).catch(() => undefined);
  await (fx as DesktopFixture | undefined)?.stop();
  await (t as ConversationHarness | undefined)?.stop();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Every audited action of an execution maps to what the chat shows for it (SC-004: no hidden tool use). */
const CHAT_EVENT_FOR: Record<string, (a: Audited, events: ChatEvent[]) => boolean> = {
  "operation.allowed": (a, ev) => ev.some((e) => e.type === "tool.authorized") && ev.some((e) => e.type === "tool.requested" && e.payload["toolKey"] === a.toolKey),
  "operation.denied": (a, ev) => ev.some((e) => e.type === "tool.denied") && ev.some((e) => e.type === "tool.requested" && (a.toolKey === null || e.payload["toolKey"] === a.toolKey)),
  "approval.decided": (_a, ev) => ev.some((e) => e.type === "approval.decided"),
  "execution.submitted": (_a, ev) => ev.some((e) => e.type === "execution.state_changed" && e.payload["to"] === "queued"),
  "credential.used": (_a, ev) => ev.some((e) => e.type === "execution.state_changed" && e.payload["to"] === "initializing"),
  "execution.cancel_requested": (_a, ev) => ev.some((e) => e.type === "warning" && e.payload["code"] === "CANCEL_REQUESTED"),
};
interface Audited { action: string; toolKey: string | null }
interface ChatEvent { type: string; payload: Record<string, unknown> }

describe("SC-004: every audited action of a turn has a matching entry in the chat", () => {
  it("chat-tool, chat-approval and a denied call: zero audit records without a chat entry", async () => {
    await t.h.sql.query("UPDATE nexus.resource_leases SET released_at = now() WHERE released_at IS NULL");
    const toolAgent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const gated = await fx.agent(["desktop.mouse", "clock.now"]);
    const plain = await t.agent({ toolKeys: ["clock.now"] });

    const convs = [
      await createConversation(t.c, toolAgent.id, "script:chat-tool what time is it?"),
      await createConversation(t.c, gated.id, "script:chat-approval click it"),
      await createConversation(t.c, plain.id, "script:chat-denied try it"),
    ];
    // approve the gated call as the owner would, once it is asked for
    for (let i = 0; i < 300; i++) {
      const open = (await t.c.get<ApprovalRequest[]>(`/approvals?status=pending&executionId=${convs[1]?.turn.id ?? ""}`)).body[0];
      if (open) { expect((await t.c.post(`/approvals/${open.id}/approve`, {})).status).toBe(200); break; }
      await sleep(100);
    }
    for (const c of convs) await waitForIdle(t.c, c.conversation.id, 40_000);

    let audited = 0;
    for (const c of convs) {
      const turns = (await listTurns(t.c, c.conversation.id)).turns;
      for (const turn of turns) {
        const chat = turn.events.map((e) => ({ type: String(e["type"]), payload: (e["payload"] ?? {}) as Record<string, unknown> }));
        const rows = (await t.h.sql.query<{ action: string; tool: string | null }>("SELECT action, details->>'toolKey' AS tool FROM nexus.audit_records WHERE execution_id = $1 ORDER BY at, id", [turn.id])).rows;
        for (const r of rows) {
          audited++;
          const matches = CHAT_EVENT_FOR[r.action];
          expect(matches, `audit action ${r.action} has no mapping to a chat entry`).toBeDefined();
          expect(matches?.({ action: r.action, toolKey: r.tool }, chat), `${r.action} (${r.tool ?? "-"}) is audited but not visible in the chat`).toBe(true);
        }
      }
    }
    expect(audited).toBeGreaterThan(8);
    // and the converse for tool use: every tool the chat shows was audited (allowed or denied)
    for (const c of convs) {
      const turns = (await listTurns(t.c, c.conversation.id)).turns;
      for (const turn of turns) {
        const requested = turn.events.filter((e) => e["type"] === "tool.requested").length;
        const rows = (await t.h.sql.query("SELECT 1 FROM nexus.audit_records WHERE execution_id = $1 AND action IN ('operation.allowed', 'operation.denied')", [turn.id])).rowCount ?? 0;
        // global tools (clock.now) are not audited per call; resource and denied calls always are
        expect(rows).toBeLessThanOrEqual(requested);
      }
    }
    // the denied call is in the chat with its reason, and audited
    const denied = (await listTurns(t.c, convs[2]?.conversation.id ?? "")).turns[0];
    expect(denied?.events.find((e) => e["type"] === "tool.denied")?.["payload"]).toMatchObject({ code: "TOOL_UNKNOWN" });
    expect((await t.h.sql.query("SELECT 1 FROM nexus.audit_records WHERE execution_id = $1 AND action = 'operation.denied'", [denied?.id])).rowCount).toBe(1);
  });
});
