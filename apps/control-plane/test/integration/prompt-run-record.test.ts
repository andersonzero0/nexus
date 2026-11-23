import type { ExecutionDetail, ModelCapture, RunPromptRecord } from "@nexus/contracts";
import { createConversation, waitForIdle } from "@nexus/testkit";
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
  for (let i = 0; i < 300; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`execution ${id} did not finish`);
};

async function captureRequest(executionId: string): Promise<{ system: string; tools: string[]; model: string }> {
  const steps = (await t.c.get<Array<{ id: string }>>(`/executions/${executionId}/steps`)).body;
  const cap = await t.c.get<ModelCapture>(`/executions/${executionId}/steps/${steps[0]?.id ?? ""}/model-capture`);
  expect(cap.status).toBe(200);
  return cap.body.request as { system: string; tools: string[]; model: string };
}

describe("GET /executions/:id/prompt (FR-007)", () => {
  it("a task: the record equals what the scripted engine received", async () => {
    const a = await t.agent({ instructions: "be brief", toolKeys: ["clock.now", "calculator.evaluate"] });
    const id = await submit(t.c, a.id, "script:prompt-echo hi");
    await waitDone(id);
    const rec = (await t.c.get<RunPromptRecord>(`/executions/${id}/prompt`)).body;
    const sent = await captureRequest(id);
    expect(rec.system).toBe(sent.system);
    expect(rec.toolsSent).toEqual(sent.tools);
    expect(rec).toMatchObject({ baseMode: "default", baseVersion: 1, toolsFound: [], aids: [], toolsLeftOut: [], reductions: [], memory: [], reminder: null, frameRefresh: null });
    expect(rec.layers.map((l) => l.kind)).toEqual(["base", "context", "instructions"]);
    expect(rec.totalTokens).toBe(rec.layers.reduce((n, l) => n + l.tokens, 0));
    expect(rec.excerptChars).toBeGreaterThan(0);
    expect((await t.c.get<ExecutionDetail>(`/executions/${id}`)).body.prompt).toEqual({ baseMode: "default", baseVersion: 1 });
  });

  it("a conversation turn has its own record", async () => {
    const a = await t.agent({ instructions: "be brief" });
    const conv = await createConversation(t.c, a.id, "script:prompt-echo hi");
    await waitForIdle(t.c, conv.conversation.id);
    const rec = (await t.c.get<RunPromptRecord>(`/executions/${conv.turn.id}/prompt`)).body;
    expect(rec.system).toBe((await captureRequest(conv.turn.id)).system);
  });

  it("404 for an execution without a record (started before spec 004), and for another owner's id; detail.prompt is null", async () => {
    const a = await t.agent({ instructions: "x" });
    const id = await submit(t.c, a.id, "script:prompt-echo hi");
    await waitDone(id);
    await t.h.sql.query("DELETE FROM nexus.run_prompts WHERE execution_id = $1", [id]);
    expect((await t.c.get(`/executions/${id}/prompt`)).status).toBe(404);
    expect((await t.c.get<ExecutionDetail>(`/executions/${id}`)).body.prompt).toBeNull();
    expect((await t.c.get(`/executions/${crypto.randomUUID()}/prompt`)).status).toBe(404);
    expect((await t.h.client().get(`/executions/${id}/prompt`)).status).toBe(401);
  });
});
