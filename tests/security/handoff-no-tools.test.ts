import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider, seedHandoffTurn } from "../../apps/control-plane/test/helpers/scenario.js";

/**
 * R17, FR-018: a turn that writes a handoff note acts on nothing. Its tool manifest is empty AND the gateway denies every call it
 * makes anyway (defence in depth: the manifest is advice to the model, the gateway is the authority), recorded and audited.
 */
let h: Harness;
beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
});
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("a handoff turn can never act (R17)", () => {
  it("gets an empty tool manifest and every gateway call is denied HANDOFF_NO_TOOLS, recorded and audited", async () => {
    const c = await loggedInClient(h);
    const agent = await createAgent(c, await scriptedProvider(c), { toolKeys: ["clock.now", "calculator.evaluate"] });
    const turnId = await seedHandoffTurn(h, c, agent.id);
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${turnId}/claim`, { runnerId: "handoff-test", jobKind: "start" }, h.runtimeToken);
    expect(claim.status).toBe(200);
    expect(claim.body.execution.conversation).toMatchObject({ kind: "handoff" });
    expect(claim.body.tools).toEqual([]); // the agent HAS tools; this turn gets none
    const token = claim.body.executionToken;
    const step = await h.internal<{ stepId: string }>("POST", `/executions/${turnId}/steps`, { index: 0, modelId: "scripted-1" }, token);

    const call = async (id: string, toolKey: string, input: unknown): Promise<ToolCallResponse> =>
      (await h.internal<ToolCallResponse>("POST", `/executions/${turnId}/tool-calls`, { idempotencyKey: `${turnId}:${id}`, stepId: step.body.stepId, toolCallId: id, toolKey, input }, token)).body;
    const attempts: Array<[string, unknown]> = [["clock.now", {}], ["calculator.evaluate", { expression: "1+1" }], ["desktop.mouse", { action: "click", x: 1, y: 1 }], ["grants.create", {}], ["not.a.tool", {}]];
    for (const [i, [tool, input]] of attempts.entries()) {
      const r = await call(`h${String(i)}`, tool, input);
      expect(r).toMatchObject({ status: "denied", reason: "tools are not available while writing a handoff note" });
    }
    const rows = (await h.sql.query<{ tool_key: string; status: string; decision_reason: string }>("SELECT tool_key, status, decision_reason FROM nexus.tool_invocations WHERE execution_id = $1 ORDER BY requested_at", [turnId])).rows;
    expect(rows).toHaveLength(attempts.length);
    expect(rows.every((r) => r.status === "denied" && r.decision_reason === "tools are not available while writing a handoff note")).toBe(true);
    const audit = (await h.sql.query<{ code: string }>("SELECT details->>'code' AS code FROM nexus.audit_records WHERE execution_id = $1 AND action = 'operation.denied'", [turnId])).rows;
    expect(audit.map((a) => a.code)).toEqual(Array(attempts.length).fill("HANDOFF_NO_TOOLS"));
    // nothing ran: no tool.executing event
    expect((await h.sql.query("SELECT 1 FROM nexus.execution_events WHERE execution_id = $1 AND type IN ('tool.executing', 'tool.succeeded')", [turnId])).rowCount).toBe(0);
  });

  it("a reply turn of the same agent keeps its tools (the rule is the turn's kind, not the agent)", async () => {
    const c = h.client();
    await c.post("/auth/login", { passphrase: "correct horse battery staple" });
    const agent = await createAgent(c, await scriptedProvider(c, "p2"), { toolKeys: ["clock.now"] });
    const r = await c.post<{ turn: { id: string } }>(`/agents/${agent.id}/conversations`, { text: "script:chat-tool hi", clientMessageId: crypto.randomUUID() });
    const claim = await h.internal<ClaimBundle>("POST", `/executions/${r.body.turn.id}/claim`, { runnerId: "reply-test", jobKind: "start" }, h.runtimeToken);
    expect(claim.body.tools.map((t) => t.key)).toEqual(["clock.now"]);
  });
});
