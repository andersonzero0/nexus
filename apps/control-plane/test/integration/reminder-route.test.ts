import type { ApprovalRequest, ClaimBundle, ExecutionDetail, ReminderResponse, ToolCallResponse } from "@nexus/contracts";
import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const waitDone = async (id: string): Promise<ExecutionDetail> => {
  for (let i = 0; i < 400; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("did not finish");
};
const events = async (id: string): Promise<Array<{ type: string; actor: string; payload: Record<string, unknown> }>> => (await t.c.get<Array<{ type: string; actor: string; payload: Record<string, unknown> }>>(`/executions/${id}/events?limit=1000`)).body;
const texts = async (id: string): Promise<string[]> =>
  (await t.h.sql.query<Record<string, unknown>>("SELECT role, content FROM nexus.transcript_entries WHERE execution_id = $1 ORDER BY version", [id])).rows.flatMap((r) => (r["role"] === "user" ? [(r["content"] as Array<{ text?: string }>).map((b) => b.text ?? "").join("")] : []));
const runRow = async (id: string): Promise<Record<string, unknown>> => (await t.h.sql.query<Record<string, unknown>>("SELECT * FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0] as Record<string, unknown>;

describe("the platform reminder through the real runtime (FR-048, US6-AS5–6)", () => {
  it("a run that ends on a failed call gets exactly one platform note, then one more step", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const id = await submit(t.c, a.id, "script:recover-failure");
    const d = await waitDone(id);
    expect(d).toMatchObject({ state: "completed", result: "Recovered: the answer is 2." }); // the script's requireInTranscript passed
    const reminders = (await events(id)).filter((e) => e.type === "platform.reminder");
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({ actor: "platform", payload: { kind: "failure", code: "TOOL_ERROR", text: "Platform note: your last action failed (TOOL_ERROR). Try another way, or tell the owner that the work is not done." } });
    expect((await texts(id)).filter((x) => x.startsWith("Platform note:"))).toEqual([reminders[0]?.payload["text"]]);
    const row = await runRow(id);
    expect(row["reminder_kind"]).toBe("failure");
    expect(row["reminder_sent_at"]).not.toBeNull();
    expect(d.stepCount).toBe(4);
  });

  it("a denied approval ends with the denial text: Do not try it again", async () => {
    const env = await seedRunningDesktopEnvironment(t.h.sql, { name: "Reminder Machine" });
    const a = await t.agent({ toolKeys: ["clock.now", "desktop.mouse"] });
    expect((await t.c.post("/grants", { agentId: a.id, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.input"] })).status).toBe(201);
    const policy = (await t.c.post<{ id: string }>("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true })).body;
    try {
      const id = await submit(t.c, a.id, "script:recover-denied");
      let pending: ApprovalRequest | undefined;
      for (let i = 0; i < 200 && !pending; i++) {
        pending = (await t.c.get<ApprovalRequest[]>(`/approvals?status=pending&executionId=${id}`)).body[0];
        if (!pending) await new Promise((r) => setTimeout(r, 100));
      }
      expect(pending).toBeDefined();
      expect((await t.c.post(`/approvals/${pending?.id ?? ""}/reject`, {})).status).toBe(200);
      const d = await waitDone(id);
      expect(d).toMatchObject({ state: "completed", result: "Understood: I did not click and I will tell you." });
      const reminder = (await events(id)).find((e) => e.type === "platform.reminder");
      expect(reminder?.payload).toMatchObject({ kind: "denial", code: "APPROVAL_REJECTED" });
      expect(String(reminder?.payload["text"])).toContain("Do not try it again");
    } finally {
      await t.c.delete(`/approval-policies/${policy.id}`);
    }
  });

  it("with reminders switched off a run that ends on a failure just ends (no note, no extra step)", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { remindersEnabled: false });
    const id = await submit(t.c, a.id, "script:recover-failure");
    const d = await waitDone(id);
    expect(d).toMatchObject({ state: "completed", result: "That failed, so I am done." }); // it ended there: the script's third turn, which requires the note, was never reached
    expect((await events(id)).filter((e) => e.type === "platform.reminder")).toEqual([]);
    expect((await runRow(id))["reminders_enabled"]).toBe(false);
  });
});

describe("the reminder route (runtime-gateway §3)", () => {
  async function failedRun(over: Record<string, unknown> = {}) {
    await t.stopRuntime();
    const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"], ...over });
    const id = await submit(t.c, a.id, "hand");
    const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "rem", jobKind: "start" }, t.h.runtimeToken)).body;
    const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
    let n = 0;
    const call = async (toolKey: string, input: unknown): Promise<ToolCallResponse> => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body;
    const remind = (body: Partial<{ runnerId: string; expectedVersion: number; stepIndex: number }> = {}, token = claim.executionToken) =>
      t.h.internal<ReminderResponse & { code?: string }>("POST", `/executions/${id}/reminder`, { runnerId: "rem", expectedVersion: 1, stepIndex: 0, ...body }, token);
    return { id, call, remind, claim, agentId: a.id };
  }

  it("sends once, is idempotent, and refuses a stale transcript version", async () => {
    const r = await failedRun();
    expect((await r.call("calculator.evaluate", { expression: "1/" })).status).toBe("failed");
    expect((await r.remind({ expectedVersion: 7 })).status).toBe(409);
    const first = await r.remind();
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ sent: true, version: 2, kind: "failure", entry: { role: "user" } });
    // the answer was lost: the retry finds the reminder already sent
    expect((await r.remind({ expectedVersion: 2 })).body).toEqual({ sent: false });
    expect(t.h.runtimeToken).toBeTruthy();
  });

  it("sends nothing when the last call succeeded, when a stop was requested, or without a failed call", async () => {
    const none = await failedRun();
    expect((await none.remind()).body).toEqual({ sent: false }); // no call at all
    await none.call("calculator.evaluate", { expression: "1/" });
    await none.call("calculator.evaluate", { expression: "1+1" }); // a later success
    expect((await none.remind()).body).toEqual({ sent: false });

    const stopped = await failedRun();
    await stopped.call("calculator.evaluate", { expression: "1/" });
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.executions SET cancel_requested_at = now() WHERE id = $1", [stopped.id]);
    expect((await stopped.remind()).body).toEqual({ sent: false });

    const noRoom = await failedRun();
    await noRoom.call("calculator.evaluate", { expression: "1/" });
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.executions SET step_count = 100000 WHERE id = $1", [noRoom.id]);
    expect((await noRoom.remind()).body).toEqual({ sent: false });
  });

  it("needs the execution token of that run and its runner", async () => {
    const r = await failedRun();
    await r.call("calculator.evaluate", { expression: "1/" });
    expect((await r.remind({}, "wrong")).status).toBe(401);
    expect((await t.h.internal("POST", `/executions/${r.id}/reminder`, { runnerId: "rem", expectedVersion: 1, stepIndex: 0 }, t.h.runtimeToken)).status).toBe(401);
    expect((await r.remind({ runnerId: "someone-else" })).status).toBe(409);
    t.startRuntime();
  });
});
