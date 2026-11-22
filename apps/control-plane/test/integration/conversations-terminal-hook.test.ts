import type { ConversationEvent } from "@nexus/contracts";
import { createConversation, getConversation, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RecoveryService } from "../../src/modules/executions/recovery.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime(); // these tests play the runtime by hand
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const entriesOf = async (executionId: string): Promise<Array<{ role: string; content: Array<Record<string, unknown>> }>> =>
  (await t.h.sql.query<{ role: string; content: Array<Record<string, unknown>> }>("SELECT role, content FROM nexus.transcript_entries WHERE execution_id = $1 ORDER BY version", [executionId])).rows;
const conversationEvents = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT id, conversation_id AS \"conversationId\", seq, type, at, actor, turn_id AS \"turnId\", payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;

/** Plays a runner up to an assistant entry holding one unanswered tool call whose invocation row has `status`. */
async function turnWithOpenCall(status: "requested" | "executing"): Promise<{ conversationId: string; turnId: string; token: string }> {
  const agent = await t.agent();
  const conv = await createConversation(t.c, agent.id, "script:chat-tool go");
  const turnId = conv.turn.id;
  const claim = await t.h.internal<{ executionToken: string }>("POST", `/executions/${turnId}/claim`, { runnerId: "hook-test", jobKind: "start" }, t.h.runtimeToken);
  const token = claim.body.executionToken;
  const step = await t.h.internal<{ stepId: string }>("POST", `/executions/${turnId}/steps`, { index: 0, modelId: "scripted-1" }, token);
  await t.h.internal("POST", `/executions/${turnId}/steps/${step.body.stepId}/complete`, { stopReason: "tool_use", modelIdUsed: "scripted-1", usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 10 } }, token);
  await t.h.internal("POST", `/executions/${turnId}/transcript`, { expectedVersion: 1, entries: [{ role: "assistant", content: [{ type: "text", text: "checking" }, { type: "tool_call", id: "call-1", name: "clock.now", input: {} }] }] }, token);
  await t.h.sql.query(
    "INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status) VALUES (gen_random_uuid(), $1, $2, 'call-1', $3, 'clock.now', '{}', $4)",
    [turnId, step.body.stepId, `${turnId}:call-1`, status],
  );
  return { conversationId: conv.conversation.id, turnId, token };
}

describe("conversation terminal hook (R4)", () => {
  it("a cancel during a tool call seals the turn with a CANCELLED synthetic result and ends cleanly", async () => {
    const { conversationId, turnId, token } = await turnWithOpenCall("requested");
    expect((await t.c.post(`/executions/${turnId}/cancel`)).status).toBe(202);
    await t.h.internal("POST", `/executions/${turnId}/finish`, { outcome: "cancelled" }, token);
    const entries = await entriesOf(turnId);
    const last = entries[entries.length - 1];
    expect(last?.role).toBe("tool");
    expect(JSON.stringify(last?.content)).toContain('"toolCallId":"call-1"');
    expect(JSON.stringify(last?.content)).toContain("CANCELLED");

    const detail = await getConversation(t.c, conversationId);
    expect(detail.activeTurn).toBeNull();
    expect(detail.status).toBe("idle");
    const row = (await t.h.sql.query<{ active_turn_id: string | null; context_tokens: number; tool_turns: number; last_tool_turn_at: string | null }>("SELECT active_turn_id, context_tokens, tool_turns, last_tool_turn_at FROM nexus.conversations WHERE id = $1", [conversationId])).rows[0];
    expect(row?.active_turn_id).toBeNull();
    expect(row?.context_tokens).toBe(160); // input + cacheRead + output of the last step, as reported
    expect(row?.tool_turns).toBe(1); // an invocation row exists, whatever its outcome
    expect(row?.last_tool_turn_at).not.toBeNull();
    const types = (await conversationEvents(conversationId)).map((e) => e.type);
    expect(types.indexOf("turn.ended")).toBeGreaterThan(types.indexOf("turn.started"));
    expect(types[types.indexOf("turn.ended") + 1]).toBe("meter.changed");
  });

  it("recovery interruption seals OUTCOME_UNKNOWN: no assistant tool call is left without a result", async () => {
    const { conversationId, turnId } = await turnWithOpenCall("executing");
    await t.h.sql.query("UPDATE nexus.executions SET runner_lease_expires_at = now() - interval '1 minute' WHERE id = $1", [turnId]);
    expect(await t.h.app.get(RecoveryService).sweep()).toBeGreaterThanOrEqual(1);
    const entries = await entriesOf(turnId);
    expect(entries.map((e) => e.role)).toEqual(["user", "assistant", "tool"]);
    expect(JSON.stringify(entries[2]?.content)).toContain("OUTCOME_UNKNOWN");
    const ended = (await conversationEvents(conversationId)).find((e) => e.type === "turn.ended");
    expect(ended?.payload).toMatchObject({ turnId, state: "interrupted", usedTools: true });
  });

  it("a plain turn that finishes counts no tool turn, and a failure reports its error", async () => {
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hi");
    const turnId = conv.turn.id;
    const claim = await t.h.internal<{ executionToken: string }>("POST", `/executions/${turnId}/claim`, { runnerId: "hook-test", jobKind: "start" }, t.h.runtimeToken);
    await t.h.internal("POST", `/executions/${turnId}/finish`, { outcome: "failed", error: { code: "RUNTIME_ERROR", message: "boom" } }, claim.body.executionToken);
    const row = (await t.h.sql.query<{ tool_turns: number; last_tool_turn_at: string | null }>("SELECT tool_turns, last_tool_turn_at FROM nexus.conversations WHERE id = $1", [conv.conversation.id])).rows[0];
    expect(row).toMatchObject({ tool_turns: 0, last_tool_turn_at: null });
    const ended = (await conversationEvents(conv.conversation.id)).find((e) => e.type === "turn.ended");
    expect(ended?.payload).toMatchObject({ state: "failed", usedTools: false, error: { code: "RUNTIME_ERROR", message: "boom" } });
  });

  it("the meter follows the last reply step and cost accumulates per step", async () => {
    t.startRuntime();
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic cost");
    const done = await waitForIdle(t.c, conv.conversation.id);
    // scripted usage is 100 in + 20 out per step; scripted-1 has a 32,768 window from the provider
    expect(done.meter).toMatchObject({ usedTokens: 120, windowTokens: 32_768, windowSource: "provider", limitTokens: 32_768, suggestHandoff: false });
    expect(done.meter.measuredModelId).toBe("scripted-1");
    expect(done.meter.share).toBeCloseTo(120 / 32_768, 6);
    await t.stopRuntime();
  });
});
