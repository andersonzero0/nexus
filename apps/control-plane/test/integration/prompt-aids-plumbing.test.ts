import type { ToolCallResponse, ToolSummary } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerPlatformAid } from "../../src/modules/gateway/platform-aids.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c);
  // the aid rows are seeded by later stories; here a stand-in row proves the plumbing
  await h.sql.query(
    `INSERT INTO nexus.tools (id, key, name, description, kind, input_schema, platform_aid)
     VALUES (gen_random_uuid(), 'tools.find', 'tools.find', 'Find more tools', 'global', '{"type":"object","properties":{"query":{"type":"string"}},"required":["query"],"additionalProperties":false}'::jsonb, true)
     ON CONFLICT (key) DO UPDATE SET platform_aid = true`,
  );
  registerPlatformAid("tools.find", (input) => Promise.resolve({ text: `found: ${String(input["query"])}` }));
}, 240_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("platform aid plumbing (R13)", () => {
  it("GET /tools never lists a platform aid", async () => {
    const list = (await c.get<ToolSummary[]>("/tools")).body;
    expect(list.map((t) => t.key)).not.toContain("tools.find");
    expect(list.length).toBeGreaterThan(0);
  });

  it("agent create and PATCH refuse to assign one (VALIDATION_FAILED)", async () => {
    const r = await c.post<{ code: string }>("/agents", { name: `aid-${Math.random().toString(36).slice(2, 7)}`, instructions: "x", providerCredentialId: provider.id, modelId: "scripted-1", toolKeys: ["clock.now", "tools.find"] });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("VALIDATION_FAILED");
    const agent = await createAgent(c, provider);
    const p = await c.patch<{ code: string }>(`/agents/${agent.id}`, { ifVersion: agent.version, toolKeys: ["clock.now", "tools.find"] });
    expect(p.status).toBe(400);
    expect(p.body.code).toBe("VALIDATION_FAILED");
  });

  it("a gateway call to an aid not in the run's aids is denied; an aid in aids skips the assignment check and reaches its executor", async () => {
    const agent = await createAgent(c, provider);
    const id = await submit(c, agent.id);
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const call = (n: string): Promise<{ status: number; body: ToolCallResponse }> =>
      h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${n}`, stepId, toolCallId: n, toolKey: "tools.find", input: { query: "sheet" } }, bundle.executionToken);

    const denied = await call("1");
    expect(denied.body).toMatchObject({ status: "denied" });
    expect((denied.body as { reason: string }).reason).toMatch(/not assigned/);

    await h.sql.query("UPDATE nexus.run_prompts SET aids = ARRAY['tools.find'] WHERE execution_id = $1", [id]);
    const ok = await call("2");
    expect(ok.body).toMatchObject({ status: "succeeded", result: { content: [{ type: "text", text: "found: sheet" }] } });
  });
});
