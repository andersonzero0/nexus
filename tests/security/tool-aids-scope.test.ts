import type { ClaimBundle, ToolCallResponse } from "@nexus/contracts";
import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import { BLOB_STORE, type BlobStore } from "../../apps/control-plane/src/infra/blob/blob-store.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../../apps/control-plane/test/helpers/conversation-harness.js";
import { giveAgentTools, seedFakeIntegration } from "../../apps/control-plane/test/helpers/prompt-fixtures.js";
import { submit } from "../../apps/control-plane/test/helpers/scenario.js";

/** FR-046, US6-AS3: what the platform tells a model about names never reaches outside what that agent may use. */
let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

async function desktop(name: string): Promise<string> {
  const env = await seedRunningDesktopEnvironment(t.h.sql, { name: `Env ${name}` });
  await t.h.sql.query("UPDATE nexus.resources SET name = $2 WHERE id = $1", [env.desktop.id, name]);
  return env.desktop.id;
}
async function start(agentId: string) {
  const id = await submit(t.c, agentId, "hand");
  const claim = (await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "scope", jobKind: "start" }, t.h.runtimeToken)).body;
  const step = (await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.executionToken)).body;
  let n = 0;
  return { id, claim, call: async (toolKey: string, input: unknown): Promise<ToolCallResponse> => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${String(++n)}`, stepId: step.stepId, toolCallId: String(n), toolKey, input }, claim.executionToken)).body };
}
const everything = (r: ToolCallResponse): string => JSON.stringify(r);
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((b) => (b.type === "text" ? b.text : "")).join("\n") : "");

describe("names stay inside the agent's grants", () => {
  it("two agents with disjoint grants and similar names: neither error ever names the other's resource", async () => {
    const alpha = await t.agent({ toolKeys: ["clock.now", "desktop.screenshot"] });
    const beta = await t.agent({ toolKeys: ["clock.now", "desktop.screenshot"] });
    const a1 = await desktop("Finance Desktop");
    const a2 = await desktop("Finance Laptop");
    const b1 = await desktop("Finance Desktop Beta");
    const b2 = await desktop("Payroll Server");
    for (const id of [a1, a2]) await t.c.post("/grants", { agentId: alpha.id, targetKind: "resource", resourceId: id, capabilities: ["desktop.view"] });
    for (const id of [b1, b2]) await t.c.post("/grants", { agentId: beta.id, targetKind: "resource", resourceId: id, capabilities: ["desktop.view"] });

    const ra = await start(alpha.id);
    const guessB = await ra.call("desktop.screenshot", { resource: "Payroll Server" });
    expect(guessB).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNKNOWN" } });
    const listOf = (r: ToolCallResponse): string => (r.status === "failed" ? r.error.message.split(/You can use: |Several desktops are available: /)[1] ?? "" : "");
    // only the name the model itself typed is echoed; the list of valid names holds this agent's resources and nothing else
    expect(listOf(guessB)).toBe('"Finance Desktop", "Finance Laptop".');
    expect(listOf(await ra.call("desktop.screenshot", {}))).toMatch(/^"Finance Desktop", "Finance Laptop"\./);
    const guessBeta = await ra.call("desktop.screenshot", { resource: "Finance Desktop Beta" });
    expect(guessBeta).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNKNOWN" } });
    expect(listOf(guessBeta)).toBe('"Finance Desktop", "Finance Laptop".');

    const rb = await start(beta.id);
    const guessA = await rb.call("desktop.screenshot", { resource: "Finance Laptop" });
    expect(guessA).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNKNOWN" } });
    expect(listOf(guessA)).toBe('"Finance Desktop Beta", "Payroll Server".');
  });

  it("resources.list never lists a resource outside the grants, even when the query names it", async () => {
    const owner = (await t.h.sql.query("SELECT id FROM nexus.local_users LIMIT 1")).rows[0]?.["id"] as string;
    const agent = await t.agent({ toolKeys: ["clock.now"] });
    for (let i = 0; i < 3; i++) {
      const id = crypto.randomUUID();
      await t.h.sql.query(`INSERT INTO nexus.resources (id, owner_id, type, origin_kind, name, status, exclusive, capabilities, config) VALUES ($1,$2,'host_filesystem','host',$3,'available',false,'["host_fs.read"]'::jsonb,'{}'::jsonb)`, [id, owner, i === 0 ? "Granted Docs" : `Hidden ${String(i)}`]);
      if (i === 0) await t.h.sql.query(`INSERT INTO nexus.permission_grants (id, owner_id, agent_id, target_kind, resource_id, capabilities, restrictions) VALUES (gen_random_uuid(), $1, $2, 'resource', $3, '["host_fs.read"]'::jsonb, '{}'::jsonb)`, [owner, agent.id, id]);
    }
    const r = await start(agent.id);
    await t.h.sql.query("UPDATE nexus.run_prompts SET aids = ARRAY['resources.list'] WHERE execution_id = $1", [r.id]);
    const all = text(await r.call("resources.list", {}));
    expect(all).toContain("Granted Docs");
    expect(all).not.toContain("Hidden");
    expect(text(await r.call("resources.list", { query: "hidden" }))).toBe("No resources match.");
  });

  it("a tool name the agent was not given is never confirmed to exist beyond its own offered list", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now"] });
    const r = await start(agent.id);
    const slip = await r.call("clock.nowish", {});
    expect(slip).toMatchObject({ status: "denied", code: "TOOL_UNKNOWN" });
    expect(everything(slip)).toContain("Closest tools you have: clock.now.");
    expect(everything(slip)).not.toMatch(/desktop|host_fs|mcp\./);
    // a real tool the agent does not have is refused as not assigned, without listing anything it was not given
    const notMine = await r.call("browser.navigate", { url: "https://example.com" });
    expect(notMine).toMatchObject({ status: "denied", code: "TOOL_NOT_ASSIGNED" });
    expect(everything(notMine)).not.toContain("Closest");
  });
});

describe("tools.find only ever returns what the agent may use (US7-AS3)", () => {
  it("never an unassigned, disabled or ungranted tool, nor another agent's integration, even when the query names it exactly", async () => {
    const owner = (await t.h.sql.query("SELECT id FROM nexus.local_users LIMIT 1")).rows[0]?.["id"] as string;
    const agent = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    await t.c.patch(`/agents/${agent.id}/prompt-settings`, { tools: { limitCount: 2 } });
    const rnd = Math.random().toString(36).slice(2, 6);
    const mine = await seedFakeIntegration(t.h.sql, owner, `Mine ${rnd}`, ["ledger_read", "ledger_disabled", "ledger_ungranted", "ledger_unassigned"], Object.fromEntries(["ledger_read", "ledger_disabled", "ledger_ungranted", "ledger_unassigned"].map((n) => [n, `ledger ${n}`])));
    await giveAgentTools(t.h.sql, owner, agent.id, [mine.toolIds[0] ?? "", mine.toolIds[1] ?? ""]); // read + disabled: assigned and granted
    await giveAgentTools(t.h.sql, owner, agent.id, [mine.toolIds[2] ?? ""]); // granted now, revoked once the run started
    // the fourth is not assigned at all
    await t.h.sql.query("UPDATE nexus.tools SET enabled = false WHERE id = $1", [mine.toolIds[1]]);
    const other = await t.agent({ toolKeys: ["clock.now"] });
    const theirs = await seedFakeIntegration(t.h.sql, owner, `Theirs ${rnd}`, ["secret_ledger"], { secret_ledger: "ledger secret" });
    await giveAgentTools(t.h.sql, owner, other.id, theirs.toolIds);
    const r = await start(agent.id);
    await t.h.sql.query("UPDATE nexus.permission_grants SET revoked_at = now(), revoked_by = 'user' WHERE tool_id = $1", [mine.toolIds[2]]);
    const res = await r.call("tools.find", { query: "ledger ledger_disabled ledger_ungranted ledger_unassigned secret_ledger" });
    const body = res.status === "succeeded" ? JSON.stringify(res) : "";
    expect(body).toContain("ledger_read");
    for (const hidden of ["ledger_disabled", "ledger_ungranted", "ledger_unassigned", "secret_ledger", theirs.id]) expect(body, hidden).not.toContain(hidden);
    // and a direct call by exact name is still refused by the gateway
    expect(await r.call(theirs.toolKeys[0] ?? "", {})).toMatchObject({ status: "denied" });
  });
});

describe("output.read only reads this agent's own outputs (US8-AS3, FR-057)", () => {
  const seedOutput = async (executionId: string, ref: string, body: string): Promise<void> => {
    const blob = await t.h.app.get<BlobStore>(BLOB_STORE).put({ kind: "tool_output", contentType: "text/plain; charset=utf-8", data: Buffer.from(body) });
    const step = (await t.h.sql.query("SELECT id FROM nexus.execution_steps WHERE execution_id = $1 LIMIT 1", [executionId])).rows[0]?.["id"] as string;
    await t.h.sql.query(
      `INSERT INTO nexus.tool_invocations (id, execution_id, step_id, tool_call_id, idempotency_key, tool_key, params, status, result_summary, truncated, result_blob_id, output_ref, ended_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, 'clock.now', '{}'::jsonb, 'succeeded', '[]'::jsonb, true, $5, $6, now())`,
      [executionId, step, `seed-${ref}`, `${executionId}:seed-${ref}`, blob.id, ref],
    );
  };
  const withAid = async (agentId: string) => {
    const r = await start(agentId);
    await t.h.sql.query("UPDATE nexus.run_prompts SET aids = ARRAY['output.read'] WHERE execution_id = $1", [r.id]);
    return r;
  };

  it("refuses refs of other agents and other tasks with the same answer as a ref that never existed", async () => {
    const mine = await t.agent({ toolKeys: ["clock.now"] });
    const theirs = await t.agent({ toolKeys: ["clock.now"] });
    const rt = await withAid(theirs.id);
    await seedOutput(rt.id, "ozzzzz1", "THEIR SECRET LINE\nsecond");
    const rm = await withAid(mine.id);
    const foreign = await rm.call("output.read", { ref: "ozzzzz1" });
    const missing = await rm.call("output.read", { ref: "ozzzzz2" });
    expect(foreign).toMatchObject({ status: "failed", error: { code: "OUTPUT_REF_UNKNOWN" } });
    const errOf = (r: ToolCallResponse, ref: string): string => (r.status === "failed" ? JSON.stringify(r.error).replace(ref, "REF") : "");
    expect(errOf(foreign, "ozzzzz1")).toBe(errOf(missing, "ozzzzz2"));
    expect(everything(foreign)).not.toContain("THEIR SECRET");
    // its own earlier output in the same run resolves
    await seedOutput(rm.id, "oyyyyy1", "my line\nsecond");
    expect(text(await rm.call("output.read", { ref: "oyyyyy1" }))).toContain("my line");
  });

  it("brute-forcing refs of the same owner finds nothing", async () => {
    const victim = await t.agent({ toolKeys: ["clock.now"] });
    const rv = await withAid(victim.id);
    await seedOutput(rv.id, "o5k2m9q", "VICTIM DATA");
    const attacker = await t.agent({ toolKeys: ["clock.now"] });
    const ra = await withAid(attacker.id);
    const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
    let hits = 0;
    for (let i = 0; i < 60; i++) {
      const ref = `o${Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * 32)]).join("")}`;
      const r = await ra.call("output.read", { ref: i === 59 ? "o5k2m9q" : ref });
      if (r.status === "succeeded") hits++;
      expect(everything(r)).not.toContain("VICTIM DATA");
    }
    expect(hits).toBe(0);
  });

  it("a deleted run's output is gone", async () => {
    const agent = await t.agent({ toolKeys: ["clock.now"] });
    const r1 = await withAid(agent.id);
    await seedOutput(r1.id, "ogone01", "ephemeral");
    const r2 = await withAid(agent.id);
    expect((await r2.call("output.read", { ref: "ogone01" })).status).toBe("failed");
    await t.h.sql.query("DELETE FROM nexus.tool_invocations WHERE execution_id = $1", [r1.id]);
    expect((await r1.call("output.read", { ref: "ogone01" })).status).toBe("failed");
  });
});
