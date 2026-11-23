import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const rename = async (resourceId: string, name: string): Promise<void> => { await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.resources SET name = $2 WHERE id = $1", [resourceId, name]); };
async function desktop(name: string, grantTo?: string): Promise<string> {
  const env = await seedRunningDesktopEnvironment(t.h.sql, { name: `Env ${name}` });
  await rename(env.desktop.id, name);
  if (grantTo) expect((await t.c.post("/grants", { agentId: grantTo, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view"] })).status).toBe(201);
  return env.desktop.id;
}
async function start(agentId: string) {
  const id = await submit(t.c, agentId, "hand");
  const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "rec", jobKind: "start" }, t.h.runtimeToken)).body;
  const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
  let n = 0;
  return { id, claim, call: async (toolKey: string, input: unknown): Promise<ToolCallResponse> => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body };
}
const msg = (r: ToolCallResponse): string => (r.status === "failed" ? `${r.error.code}|${r.error.message}` : r.status === "denied" ? `${r.code ?? ""}|${r.reason}` : r.status);

describe("resource name errors (FR-046, US6-AS1–3)", () => {
  it("an unknown name lists the in-scope names of that type; no name with two desktops is ambiguous; nothing outside the grants is ever named", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "desktop.screenshot"] });
    await desktop("Main", a.id);
    await desktop("Lab", a.id);
    await desktop("Secret"); // the owner's own resource, not granted to this agent
    const r = await start(a.id);
    expect(msg(await r.call("desktop.screenshot", { resource: "Main PC" }))).toBe('RESOURCE_UNKNOWN|No desktop named "Main PC". You can use: "Lab", "Main".');
    expect(msg(await r.call("desktop.screenshot", {}))).toBe('RESOURCE_AMBIGUOUS|Several desktops are available: "Lab", "Main". Pass one of these names in "resource".');
    const secret = msg(await r.call("desktop.screenshot", { resource: "Secret" }));
    expect(secret).toBe('RESOURCE_UNKNOWN|No desktop named "Secret". You can use: "Lab", "Main".');
    expect(secret).not.toMatch(/Secret".*Secret/); // only the name the model itself gave
    const named = await r.call("desktop.screenshot", { resource: "main" });
    expect(named.status === "failed" ? named.error.code : named.status).not.toMatch(/RESOURCE_(UNKNOWN|AMBIGUOUS)/); // it resolved and went on to the adapter
  });

  it("more than 10 in-scope names are cut to 10, sorted", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "desktop.screenshot"] });
    for (let i = 0; i < 12; i++) await desktop(`Machine ${String(i).padStart(2, "0")}`, a.id);
    const r = await start(a.id);
    const m = msg(await r.call("desktop.screenshot", { resource: "nope" }));
    const listed = m.split("You can use: ")[1]?.replace(/\.$/, "").split(", ") ?? [];
    expect(listed).toHaveLength(10);
    expect(listed[0]).toBe('"Machine 00"');
    expect(listed.at(-1)).toBe('"Machine 09"');
  });
});

describe("tool name errors (FR-047, US6-AS4)", () => {
  it("a usable tool that was left out is TOOL_NOT_OFFERED with the closest offered tools; an unknown key has the same shape; denied.code is set", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const r = await start(a.id);
    // simulate a selection that left the calculator out
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.run_prompts SET tool_keys_sent = ARRAY['clock.now'] WHERE execution_id = $1", [r.id]);
    expect(msg(await r.call("calculator.evaluate", { expression: "1+1" }))).toBe('TOOL_NOT_OFFERED|Tool "calculator.evaluate" is not available in this run. Closest tools you have: clock.now.');
    expect(msg(await r.call("clock.nowish", {}))).toBe('TOOL_UNKNOWN|There is no tool "clock.nowish". Closest tools you have: clock.now.');
    // the find hint appears only when the run was given tools.find
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.run_prompts SET aids = ARRAY['tools.find'] WHERE execution_id = $1", [r.id]);
    expect(msg(await r.call("calculator.evaluate", { expression: "1+1" }))).toBe('TOOL_NOT_OFFERED|Tool "calculator.evaluate" is not available in this run. Closest tools you have: clock.now, tools.find. Call tools.find to look for more.');
    const audit = (await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.audit_records WHERE action = 'operation.denied' AND execution_id = $1", [r.id])).rows[0]?.["n"];
    expect(audit).toBe(3);
  });

  it("an execution without a stored prompt skips the offered check and keeps the old texts", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const r = await start(a.id);
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.run_prompts WHERE execution_id = $1", [r.id]);
    expect(msg(await r.call("calculator.evaluate", { expression: "1+1" }))).toBe("succeeded");
    expect(msg(await r.call("no.such.tool", {}))).toBe("TOOL_UNKNOWN|unknown tool no.such.tool");
  });
});
