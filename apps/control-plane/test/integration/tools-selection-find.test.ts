import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { createConversation, sendMessage } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { giveAgentTools, makeContinuable, seedFakeIntegration } from "../helpers/prompt-fixtures.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
let owner: string;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime();
  owner = (await t.h.sql.query<Record<string, unknown>>("SELECT id FROM nexus.local_users LIMIT 1")).rows[0]?.["id"] as string;
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const uniq = (p: string): string => `${p} ${Math.random().toString(36).slice(2, 6)}`;
async function setup(toolNames: readonly string[], desc: Record<string, string> = {}) {
  const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
  await t.c.patch(`/agents/${a.id}/prompt-settings`, { tools: { limitCount: 2 } });
  const integ = await seedFakeIntegration(t.h.sql, owner, uniq("Find"), toolNames, desc);
  await giveAgentTools(t.h.sql, owner, a.id, integ.toolIds);
  return { a, integ };
}
async function start(agentId: string, text = "hand") {
  const id = await submit(t.c, agentId, text);
  const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "find", jobKind: "start" }, t.h.runtimeToken)).body;
  const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
  let n = 0;
  return { id, claim, call: async (toolKey: string, input: unknown): Promise<ToolCallResponse> => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body };
}
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((b) => (b.type === "text" ? b.text : "")).join("") : JSON.stringify(r));
const added = (r: ToolCallResponse): Array<{ key: string; description: string; inputSchema: unknown }> => (r.status === "succeeded" ? ((r as { addedTools?: Array<{ key: string; description: string; inputSchema: unknown }> }).addedTools ?? []) : []);
const found = async (id: string): Promise<string[]> => (await t.h.sql.query<Record<string, unknown>>("SELECT tools_found FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0]?.["tools_found"] as string[];

describe("tools.find (R14, US7-AS2/3/6)", () => {
  it("returns the matching tools with addedTools, offers them from the next call, and records them", async () => {
    const { a, integ } = await setup(["sheet_read", "sheet_write", "mail_send"], { sheet_read: "Reads a spreadsheet", sheet_write: "Writes a spreadsheet", mail_send: "Sends an email" });
    const r = await start(a.id);
    expect(r.claim.tools.map((x) => x.key)).toContain("tools.find");
    expect(r.claim.tools.some((x) => x.key.startsWith("mcp."))).toBe(false);
    const res = await r.call("tools.find", { query: "spreadsheet" });
    expect(res.status).toBe("succeeded");
    expect(added(res).map((x) => x.key).sort()).toEqual([integ.toolKeys[0], integ.toolKeys[1]].sort());
    expect(text(res)).toContain(`${integ.toolKeys[0] ?? ""}: Reads a spreadsheet`);
    expect(text(res).endsWith("These tools are available from your next step.")).toBe(true);
    expect([...(await found(r.id))].sort()).toEqual(added(res).map((x) => x.key).sort());
    // callable now: it reaches the adapter (the server behind it does not exist), it is not refused as unoffered
    const call = await r.call(integ.toolKeys[0] ?? "", {});
    expect(call.status === "denied" ? call.code : "").not.toBe("TOOL_NOT_OFFERED");
    // the mail tool was not found, so it is still not offered
    const mail = await r.call(integ.toolKeys[2] ?? "", {});
    expect(mail).toMatchObject({ status: "denied", code: "TOOL_NOT_OFFERED" });
    expect(text(await r.call("tools.find", { query: "quantum unicorn" }))).toBe("No other tools match.");
  });

  it("at most 5 per call and 8 per run, then a clear message", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `report_${String(i).padStart(2, "0")}`);
    const { a } = await setup(names, Object.fromEntries(names.map((n) => [n, "Builds a report"])));
    const r = await start(a.id);
    const first = await r.call("tools.find", { query: "report" });
    expect(added(first)).toHaveLength(5);
    expect(added(await r.call("tools.find", { query: "report" }))).toHaveLength(3); // 8 in all
    expect(text(await r.call("tools.find", { query: "report" }))).toBe("You already found the maximum of 8 tools in this run.");
    expect(await found(r.id)).toHaveLength(8);
  });

  it("a continue claim includes the tools found", async () => {
    const { a, integ } = await setup(["sheet_read", "mail_send"], { sheet_read: "Reads a spreadsheet" });
    const r = await start(a.id);
    await r.call("tools.find", { query: "spreadsheet" });
    await makeContinuable(t.h.sql, r.id);
    const again = (await t.h.internal<ClaimBundle>("POST", `/executions/${r.id}/claim`, { runnerId: "find2", jobKind: "continue" }, t.h.runtimeToken)).body;
    expect(again.tools.map((x) => x.key)).toContain(integ.toolKeys[0]);
    expect(again.tools.map((x) => x.key)).toContain("tools.find");
    expect(again.tools.map((x) => x.key)).not.toContain(integ.toolKeys[1]);
  });

  it("in a conversation the frame keeps what was found for later turns, and a settings change reselects while carrying it over", async () => {
    const { a, integ } = await setup(["sheet_read", "mail_send"], { sheet_read: "Reads a spreadsheet" });
    const conv = await createConversation(t.c, a.id, "hello there");
    const turn1 = conv.turn.id;
    const claim1 = (await t.h.internal<ClaimBundle>("POST", `/executions/${turn1}/claim`, { runnerId: "c1", jobKind: "start" }, t.h.runtimeToken)).body;
    const step1 = (await t.h.internal<{ stepId: string }>("POST", `/executions/${turn1}/steps`, { index: 0, modelId: "scripted-1" }, claim1.executionToken)).body;
    await t.h.internal("POST", `/executions/${turn1}/tool-calls`, { idempotencyKey: `${turn1}:1`, stepId: step1.stepId, toolCallId: "1", toolKey: "tools.find", input: { query: "spreadsheet" } }, claim1.executionToken);
    await t.h.internal("POST", `/executions/${turn1}/steps/${step1.stepId}/complete`, { stopReason: "end_turn", modelIdUsed: "scripted-1", usage: { inputTokens: 5, outputTokens: 1 } }, claim1.executionToken);
    await t.h.internal("POST", `/executions/${turn1}/finish`, { outcome: "completed", result: "ok" }, claim1.executionToken);
    const frame1 = (await t.h.sql.query<Record<string, unknown>>("SELECT tool_keys, tools_found FROM nexus.conversation_prompt_frames WHERE conversation_id = $1", [conv.conversation.id])).rows[0];
    expect(frame1?.["tools_found"]).toEqual([integ.toolKeys[0]]);

    const turn2 = (await sendMessage(t.c, conv.conversation.id, "again")).turn?.id ?? "";
    const claim2 = (await t.h.internal<ClaimBundle>("POST", `/executions/${turn2}/claim`, { runnerId: "c2", jobKind: "start" }, t.h.runtimeToken)).body;
    const keys2 = claim2.tools.map((x) => x.key);
    expect(keys2).toContain(integ.toolKeys[0]);
    expect(keys2).not.toContain(integ.toolKeys[1]);
    // the owner changes the tool settings: the choice is made again, what was found is carried over, and the frame says tools changed
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { tools: { limitCount: 3 } });
    await t.h.internal("POST", `/executions/${turn2}/finish`, { outcome: "completed", result: "ok" }, claim2.executionToken).catch(() => undefined);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.executions SET state = 'completed', runner_lease_expires_at = NULL, ended_at = now() WHERE id = $1", [turn2]);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.conversations SET active_turn_id = NULL WHERE id = $1", [conv.conversation.id]);
    const turn3 = (await sendMessage(t.c, conv.conversation.id, "third")).turn?.id ?? "";
    const claim3 = (await t.h.internal<ClaimBundle>("POST", `/executions/${turn3}/claim`, { runnerId: "c3", jobKind: "start" }, t.h.runtimeToken)).body;
    expect(claim3.tools.map((x) => x.key)).toContain(integ.toolKeys[0]);
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT refresh_reason FROM nexus.conversation_prompt_frames WHERE conversation_id = $1", [conv.conversation.id])).rows[0]?.["refresh_reason"]).toBe("tools_changed");
  });
});
