import type { ConversationEvent, HeartbeatResponse, InboxResponse, Problem } from "@nexus/contracts";
import { createConversation, sendMessageRaw } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime(); // the tests play the runtime by hand
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const RUNNER = "inbox-test";
const claimRunning = async (executionId: string): Promise<string> => {
  const claim = await t.h.internal<{ executionToken: string }>("POST", `/executions/${executionId}/claim`, { runnerId: RUNNER, jobKind: "start" }, t.h.runtimeToken);
  const token = claim.body.executionToken;
  await t.h.internal("POST", `/executions/${executionId}/steps`, { index: 0, modelId: "scripted-1" }, token); // initializing → running
  return token;
};
const inbox = (id: string, token: string, body: Record<string, unknown>) => t.h.internal<InboxResponse & Partial<Problem>>("POST", `/executions/${id}/inbox`, { runnerId: RUNNER, ...body }, token);
const events = async (conversationId: string): Promise<ConversationEvent[]> =>
  (await t.h.sql.query<ConversationEvent>("SELECT type, seq, payload, turn_id AS \"turnId\" FROM nexus.conversation_events WHERE conversation_id = $1 ORDER BY seq", [conversationId])).rows;

async function runningTurn(): Promise<{ conversationId: string; turnId: string; token: string; agentId: string }> {
  const agent = await t.agent();
  const conv = await createConversation(t.c, agent.id, "script:chat-multistep go");
  return { conversationId: conv.conversation.id, turnId: conv.turn.id, token: await claimRunning(conv.turn.id), agentId: agent.id };
}

describe("send while a turn works; /inbox delivery (R3)", () => {
  it("a send during an active turn is pending (202, no turn) and announced; the heartbeat reports it", async () => {
    const { conversationId, turnId, token } = await runningTurn();
    const sent = await sendMessageRaw(t.c, conversationId, "also check store D");
    expect(sent.status).toBe(202);
    expect(sent.body).toMatchObject({ message: { status: "pending", ordinal: 2 }, turn: null });
    const accepted = (await events(conversationId)).find((e) => e.type === "message.accepted" && (e.payload as { ordinal: number }).ordinal === 2);
    expect(accepted?.payload).toMatchObject({ status: "pending", text: "also check store D" });
    const hb = await t.h.internal<HeartbeatResponse>("POST", `/executions/${turnId}/heartbeat`, { runnerId: RUNNER }, token);
    expect(hb.body.inbox).toEqual({ pending: 1 });
  });

  it("delivers every pending message oldest first, in one transaction, exactly once", async () => {
    const { conversationId, turnId, token } = await runningTurn();
    for (const text of ["first extra", "second extra", "third extra"]) await sendMessageRaw(t.c, conversationId, text);
    const hb = await t.h.internal<HeartbeatResponse>("POST", `/executions/${turnId}/heartbeat`, { runnerId: RUNNER }, token);
    expect(hb.body.inbox?.pending).toBe(3);
    const version = (await t.h.sql.query<{ transcript_version: number }>("SELECT transcript_version FROM nexus.executions WHERE id = $1", [turnId])).rows[0]?.transcript_version ?? 0;
    const res = await inbox(turnId, token, { expectedVersion: version, stepIndex: 2 });
    expect(res.status).toBe(200);
    expect(res.body.delivered).toBe(3);
    expect(res.body.version).toBe(version + 3);
    expect(res.body.entries.map((e) => (e.content[0] as { text: string }).text)).toEqual(["first extra", "second extra", "third extra"]);
    expect(res.body.entries.every((e) => e.role === "user")).toBe(true);

    const rows = (await t.h.sql.query<{ status: string; delivered_step_index: number | null; turn_id: string | null }>("SELECT status, delivered_step_index, turn_id FROM nexus.conversation_messages WHERE conversation_id = $1 AND ordinal > 1 ORDER BY ordinal", [conversationId])).rows;
    expect(rows).toEqual(Array.from({ length: 3 }, () => ({ status: "delivered", delivered_step_index: 2, turn_id: turnId })));
    const exec = (await t.h.sql.query<{ type: string; payload: { text: string; stepIndex: number } }>("SELECT type, payload FROM nexus.execution_events WHERE execution_id = $1 AND type = 'conversation.message_delivered' ORDER BY seq", [turnId])).rows;
    expect(exec.slice(1).map((e) => [e.payload.text, e.payload.stepIndex])).toEqual([["first extra", 2], ["second extra", 2], ["third extra", 2]]);
    const delivered = (await events(conversationId)).filter((e) => e.type === "message.delivered");
    expect(delivered.at(-1)?.payload).toMatchObject({ turnId, stepIndex: 2 });
    expect(((delivered.at(-1)?.payload as { messageIds: string[] }).messageIds)).toHaveLength(3);
    const entries = (await t.h.sql.query<{ version: number; role: string }>("SELECT version, role FROM nexus.transcript_entries WHERE execution_id = $1 ORDER BY version", [turnId])).rows;
    expect(entries.map((e) => e.version)).toEqual(Array.from({ length: version + 3 }, (_, i) => i + 1));

    // exactly once: a second call finds nothing, and the old version no longer fits
    const again = await inbox(turnId, token, { expectedVersion: version + 3, stepIndex: 3 });
    expect(again.body).toMatchObject({ delivered: 0, entries: [], version: version + 3 });
    expect((await inbox(turnId, token, { expectedVersion: version, stepIndex: 3 })).status).toBe(409);
  });

  it("a wrong expectedVersion is VERSION_CONFLICT and nothing is delivered", async () => {
    const { conversationId, turnId, token } = await runningTurn();
    await sendMessageRaw(t.c, conversationId, "wait");
    const res = await inbox(turnId, token, { expectedVersion: 99, stepIndex: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("VERSION_CONFLICT");
    expect((await t.h.sql.query("SELECT 1 FROM nexus.conversation_messages WHERE conversation_id = $1 AND status = 'pending'", [conversationId])).rowCount).toBe(1);
  });

  it("refuses a task, a turn not yet running, another runner and a turn that is being stopped", async () => {
    // a task
    const agent = await t.agent();
    const task = await submit(t.c, agent.id, "a task");
    const taskClaim = await t.h.internal<{ executionToken: string }>("POST", `/executions/${task}/claim`, { runnerId: RUNNER, jobKind: "start" }, t.h.runtimeToken);
    await t.h.internal("POST", `/executions/${task}/steps`, { index: 0, modelId: "scripted-1" }, taskClaim.body.executionToken);
    const hbTask = await t.h.internal<HeartbeatResponse>("POST", `/executions/${task}/heartbeat`, { runnerId: RUNNER }, taskClaim.body.executionToken);
    expect(hbTask.body.inbox).toBeUndefined();
    const forTask = await inbox(task, taskClaim.body.executionToken, { expectedVersion: 1, stepIndex: 0 });
    expect(forTask).toMatchObject({ status: 409, body: { code: "INVALID_TRANSITION" } });

    // a turn that is claimed but not running yet
    const conv = await createConversation(t.c, (await t.agent()).id, "script:chat-multistep go");
    const claim = await t.h.internal<{ executionToken: string }>("POST", `/executions/${conv.turn.id}/claim`, { runnerId: RUNNER, jobKind: "start" }, t.h.runtimeToken);
    expect(await inbox(conv.turn.id, claim.body.executionToken, { expectedVersion: 1, stepIndex: 0 })).toMatchObject({ status: 409, body: { code: "INVALID_TRANSITION" } });
    await t.h.internal("POST", `/executions/${conv.turn.id}/steps`, { index: 0, modelId: "scripted-1" }, claim.body.executionToken);

    // another runner
    expect(await inbox(conv.turn.id, claim.body.executionToken, { expectedVersion: 1, stepIndex: 1, runnerId: "someone-else" })).toMatchObject({ status: 409, body: { code: "INVALID_TRANSITION" } });
    // being stopped
    await sendMessageRaw(t.c, conv.conversation.id, "late");
    await t.c.post(`/executions/${conv.turn.id}/cancel`);
    expect(await inbox(conv.turn.id, claim.body.executionToken, { expectedVersion: 1, stepIndex: 1 })).toMatchObject({ status: 409, body: { code: "INVALID_TRANSITION" } });
    expect((await t.h.sql.query("SELECT 1 FROM nexus.conversation_messages WHERE conversation_id = $1 AND status = 'pending'", [conv.conversation.id])).rowCount).toBe(1);
  });

  it("the 11th pending message is refused with PENDING_QUEUE_FULL and nothing is stored", async () => {
    const { conversationId } = await runningTurn();
    for (let i = 1; i <= 10; i++) expect((await sendMessageRaw(t.c, conversationId, `m${String(i)}`)).status).toBe(202);
    const refused = await sendMessageRaw(t.c, conversationId, "one too many");
    expect(refused.status).toBe(409);
    expect(refused.body as unknown as Problem).toMatchObject({ code: "PENDING_QUEUE_FULL", context: { pending: 10 } });
    expect((await t.h.sql.query("SELECT 1 FROM nexus.conversation_messages WHERE conversation_id = $1", [conversationId])).rowCount).toBe(11); // the first message + 10
    const detail = await t.c.get<{ canSend: boolean; sendBlockedReason: { code: string } | null; pending: unknown[] }>(`/conversations/${conversationId}`);
    expect(detail.body).toMatchObject({ canSend: false, sendBlockedReason: { code: "PENDING_QUEUE_FULL" } });
    expect(detail.body.pending).toHaveLength(10);
  });

  it("a stored text is redacted before insert", async () => {
    const { conversationId } = await runningTurn();
    const res = await sendMessageRaw(t.c, conversationId, "my key is sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA ok");
    expect((res.body).message.status).toBe("pending");
    const text = (await t.h.sql.query<{ text: string }>("SELECT text FROM nexus.conversation_messages WHERE conversation_id = $1 AND ordinal = 2", [conversationId])).rows[0]?.text ?? "";
    expect(text).not.toContain("AAAAAAAAAAAAAAAAAAAA");
  });
});
