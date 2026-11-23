import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import type { PromptTestCreated, PromptTestView } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../../apps/control-plane/test/helpers/conversation-harness.js";
import { InternalApiServer } from "../../apps/control-plane/src/modules/internal-api/internal-api.server.js";

/** SC-016: a prompt Test whose scripted reply proposes a resource tool, an approval-gated tool and a denied tool changes nothing. */
let t: ConversationHarness;
let agentId: string;
beforeAll(async () => {
  t = await startConversationHarness();
  const env = await seedRunningDesktopEnvironment(t.h.sql, { name: "Side Effects Machine" });
  const agent = await t.agent({ toolKeys: ["clock.now", "desktop.mouse", "desktop.screenshot"] });
  agentId = agent.id;
  expect((await t.c.post("/grants", { agentId, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.input", "desktop.view"] })).status).toBe(201);
  expect((await t.c.post("/approval-policies", { resourceType: "desktop", capabilityKey: "desktop.input", requiresApproval: true })).status).toBe(201);
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const WATCHED = ["executions", "conversations", "conversation_messages", "conversation_events", "execution_events", "tool_invocations", "approval_requests", "transcript_entries", "execution_steps", "resource_leases", "visual_captures"];
async function snapshot(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of WATCHED) out[table] = (await t.h.sql.query(`SELECT count(*)::int AS n FROM nexus.${table}`)).rows[0]?.["n"] as number;
  out["audit_other"] = (await t.h.sql.query("SELECT count(*)::int AS n FROM nexus.audit_records WHERE action NOT IN ('agent.prompt_tested','provider.credential_used')")).rows[0]?.["n"] as number;
  return out;
}

describe("a prompt Test creates nothing and never reaches the gateway (SC-016)", () => {
  it("leaves every watched table unchanged, calls the tool-call route 0 times and sends no live frame", async () => {
    const server = t.h.app.get(InternalApiServer);
    const routeHits: string[] = [];
    const original = (server as unknown as { handle: (req: { url?: string; method?: string }, res: unknown) => Promise<void> }).handle.bind(server);
    (server as unknown as { handle: unknown }).handle = (req: { url?: string; method?: string }, res: unknown) => {
      routeHits.push(`${req.method ?? ""} ${req.url ?? ""}`);
      return original(req, res);
    };
    const before = await snapshot();
    const r = await t.c.post<PromptTestCreated>(`/agents/${agentId}/prompt/tests`, {
      sampleMessage: "script:prompt-test-calls do things", configs: [{ label: "A", baseMode: "default" }, { label: "B", baseMode: "off" }],
    });
    expect(r.status).toBe(202);
    for (const test of r.body.tests) {
      for (let i = 0; i < 300; i++) {
        const v = (await t.c.get<PromptTestView>(`/prompt-tests/${test.id}`)).body;
        if (v.state === "done" || v.state === "failed") { expect(v.state).toBe("done"); break; }
        await new Promise((x) => setTimeout(x, 100));
      }
    }
    expect(await snapshot()).toEqual(before);
    expect(routeHits.filter((h) => h.includes("/tool-calls"))).toEqual([]);
    expect(routeHits.some((h) => h.includes("/prompt-tests/") && h.includes("/claim"))).toBe(true);
    expect(routeHits.some((h) => h.includes("/prompt-tests/") && h.includes("/result"))).toBe(true);
    // the proposed calls were only labelled
    const labelled = (await t.h.sql.query("SELECT result FROM nexus.prompt_tests WHERE group_id = $1", [r.body.groupId])).rows;
    expect(labelled).toHaveLength(2);
    for (const row of labelled) {
      const verdicts = (row["result"] as { toolCalls: Array<{ verdict: string }> }).toolCalls.map((c) => c.verdict).sort();
      expect(verdicts).toEqual(["will_run", "would_ask_approval", "would_be_denied"]);
    }
  });

  it("the runtime's Test worker never imports the tool-call client method", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../apps/agent-runtime/src/worker/prompt-test-worker.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/callTool|pollToolCall|forExecution|\/tool-calls/);
  });
});
