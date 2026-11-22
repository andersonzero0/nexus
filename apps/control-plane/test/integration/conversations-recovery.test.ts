import type { ConversationEvent } from "@nexus/contracts";
import { createConversation, getConversation, listTurns, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RecoveryService } from "../../src/modules/executions/recovery.service.js";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { PASSPHRASE } from "../helpers/scenario.js";

// SC-006: a restart during a tool call leaves the conversation at its last consistent checkpoint, never re-runs the call, keeps the pending
// message, and the message starts the next reply — which is told the call's outcome is unknown.

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime(); // these tests play the runtime by hand, then bring the real one back
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const entriesOf = async (executionId: string): Promise<Array<{ role: string; content: Array<Record<string, unknown>> }>> =>
  (await t.h.sql.query<{ role: string; content: Array<Record<string, unknown>> }>("SELECT role, content FROM nexus.transcript_entries WHERE execution_id = $1 ORDER BY version", [executionId])).rows;
const events = async (id: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [id])).rows;
const relogin = async (): Promise<void> => {
  const r = await t.c.post("/auth/login", { passphrase: PASSPHRASE });
  if (r.status >= 300) throw new Error(`login failed: ${String(r.status)}`);
};

/** Plays a runner up to a tool call that is executing when everything dies. Returns what the test needs to check afterwards. */
async function killedDuringToolCall(pendingText: string): Promise<{ conversationId: string; turnId: string; invocationId: string; pendingId: string }> {
  const agent = await t.agent();
  const conv = await createConversation(t.c, agent.id, "script:chat-recover go");
  const turnId = conv.turn.id;
  const claim = await t.h.internal<{ executionToken: string }>("POST", `/executions/${turnId}/claim`, { runnerId: "recovery-test", jobKind: "start" }, t.h.runtimeToken);
  const token = claim.body.executionToken;
  const step = await t.h.internal<{ stepId: string }>("POST", `/executions/${turnId}/steps`, { index: 0, modelId: "scripted-1" }, token);
  await t.h.internal("POST", `/executions/${turnId}/steps/${step.body.stepId}/complete`, { stopReason: "tool_use", modelIdUsed: "scripted-1", usage: { inputTokens: 100, outputTokens: 20 } }, token);
  await t.h.internal("POST", `/executions/${turnId}/transcript`, { expectedVersion: 1, entries: [{ role: "assistant", content: [{ type: "text", text: "Checking the clock." }, { type: "tool_call", id: "call-1", name: "clock.now", input: { timezone: "UTC" } }] }] }, token);
  const invocationId = (
    await t.h.sql.query<{ id: string }>(
      `INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status, decision, safe_to_retry, started_at)
       VALUES (gen_random_uuid(), $1, $2, 'call-1', $3, 'clock.now', '{}'::jsonb, 'executing', 'allowed', true, now()) RETURNING id`,
      [turnId, step.body.stepId, `${turnId}:call-1`],
    )
  ).rows[0]?.id ?? "";
  // a message sent while the call is running waits
  const sent = await sendMessage(t.c, conv.conversation.id, pendingText);
  expect(sent.message.status).toBe("pending");
  // kill -9: the runner stops heartbeating
  await t.h.sql.query("UPDATE nexus.executions SET runner_lease_expires_at = now() - interval '1 minute' WHERE id = $1", [turnId]);
  return { conversationId: conv.conversation.id, turnId, invocationId, pendingId: sent.message.id };
}

const invocationCount = async (turnId: string): Promise<number> => Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.tool_invocations WHERE execution_id = $1", [turnId])).rows[0]?.n);

describe("recovery of a conversation (SC-006)", () => {
  it("after a control-plane restart: interrupted, outcome unknown, sealed, the pending message starts the next reply that sees OUTCOME_UNKNOWN", async () => {
    const { conversationId, turnId, invocationId, pendingId } = await killedDuringToolCall("and tell me what happened");
    await t.h.restart();
    await relogin();

    const exec = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [turnId])).rows[0];
    expect(exec?.state).toBe("interrupted");
    expect((await t.h.sql.query<{ status: string }>("SELECT status FROM nexus.tool_invocations WHERE id = $1", [invocationId])).rows[0]?.status).toBe("outcome_unknown");
    const sealed = await entriesOf(turnId);
    expect(sealed.map((e) => e.role)).toEqual(["user", "assistant", "tool"]); // no assistant tool call without a result, no half entry
    expect(JSON.stringify(sealed[2]?.content)).toContain("OUTCOME_UNKNOWN");

    // recovery handed the pending message over: it started turn 2 in the same transaction that ended turn 1
    const detail = await getConversation(t.c, conversationId);
    expect(detail.pending).toEqual([]);
    const turns = (await listTurns(t.c, conversationId)).turns.sort((a, b) => a.number - b.number);
    expect(turns.map((x) => x.number)).toEqual([1, 2]);
    const delivered = (await t.h.sql.query<{ turn_id: string; status: string }>("SELECT turn_id, status FROM nexus.conversation_messages WHERE id = $1", [pendingId])).rows[0];
    expect(delivered).toMatchObject({ status: "delivered", turn_id: turns[1]?.id });
    const types = (await events(conversationId)).map((e) => e.type);
    expect(types.indexOf("turn.ended")).toBeLessThan(types.lastIndexOf("turn.started"));
    expect((await events(conversationId)).find((e) => e.type === "turn.ended")?.payload).toMatchObject({ turnId, state: "interrupted" });

    // the runtime comes back: the next reply is dispatched and its step passes requireInTranscript ["OUTCOME_UNKNOWN"]
    t.startRuntime();
    await waitForIdle(t.c, conversationId, 30_000);
    const second = (await listTurns(t.c, conversationId)).turns.find((x) => x.number === 2);
    expect(second?.state).toBe("completed");
    const reply = second?.events.filter((e) => e["type"] === "agent.message").at(-1)?.["payload"] as { text: string };
    expect(reply.text).toContain("unknown outcome");
    expect(reply.text).toContain("and tell me what happened");
    // nothing ran twice
    expect(await invocationCount(turnId)).toBe(1);
    await t.stopRuntime();
  }, 120_000);

  it("20 runs: every interruption during a tool call keeps the pending message and never re-executes the call", async () => {
    for (let run = 0; run < 20; run++) {
      const { conversationId, turnId, pendingId } = await killedDuringToolCall(`message ${String(run)}`);
      expect(await t.h.app.get(RecoveryService).sweep()).toBeGreaterThanOrEqual(1);
      const row = (await t.h.sql.query<{ state: string }>("SELECT state FROM nexus.executions WHERE id = $1", [turnId])).rows[0];
      expect(row?.state).toBe("interrupted");
      const entries = await entriesOf(turnId);
      expect(entries.map((e) => e.role)).toEqual(["user", "assistant", "tool"]);
      const message = (await t.h.sql.query<{ status: string; turn_id: string | null }>("SELECT status, turn_id FROM nexus.conversation_messages WHERE id = $1", [pendingId])).rows[0];
      // handed over, in the transaction that ended the interrupted turn, to the NEXT turn (queued: no runtime is connected in this test)
      expect(message?.status).toBe("delivered");
      expect(message?.turn_id).not.toBe(turnId);
      const next = (await t.h.sql.query<{ state: string; turn_number: number }>("SELECT state, turn_number FROM nexus.executions WHERE id = $1", [message?.turn_id])).rows[0];
      expect(next).toMatchObject({ state: "queued", turn_number: 2 });
      expect(await invocationCount(turnId)).toBe(1);
      const delivered = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.execution_events WHERE execution_id IN (SELECT id FROM nexus.executions WHERE conversation_id = $1) AND type = 'conversation.message_delivered' AND payload->>'messageId' = $2", [conversationId, pendingId])).rows[0]?.n);
      expect(delivered).toBeLessThanOrEqual(1);
    }
  }, 180_000);
});
