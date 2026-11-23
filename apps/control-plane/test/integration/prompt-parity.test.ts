import type { ClaimBundle } from "@nexus/contracts";
import { createConversation, setAgentPromptSettings } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ToolResolutionService } from "../../src/modules/agents/tool-resolution.service.js";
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

const claim = async (id: string): Promise<ClaimBundle> => {
  const r = await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "parity", jobKind: "start" }, t.h.runtimeToken);
  expect(r.status).toBe(200);
  return r.body;
};

/** What the pre-004 claim sent for these tools (ToolResolutionService output, usable only, in key order). */
async function preFeatureManifest(agentId: string): Promise<unknown> {
  const service = t.h.app.get(ToolResolutionService);
  const resolved = await service.resolveForAgent(agentId, "none", undefined);
  return resolved.filter((r) => r.usable).map((r) => ({ key: r.tool.key, description: r.tool.description, inputSchema: r.tool.inputSchema, kind: r.tool.kind }));
}

describe("SC-010 parity: base Off, no resources, memory none, tools within limit", () => {
  it("a task receives exactly the pre-004 system prompt and tool list", async () => {
    const agent = await t.agent({ instructions: "Be brief, and keep   odd  spacing.\n\nTwo paragraphs." });
    await setAgentPromptSettings(t.h.sql, agent.id, { baseMode: "off" });
    const bundle = await claim(await submit(t.c, agent.id, "hello"));
    expect(bundle.agent.instructions).toBe("Be brief, and keep   odd  spacing.\n\nTwo paragraphs.");
    expect(bundle.tools).toEqual(await preFeatureManifest(agent.id));
    await expect(JSON.stringify(bundle.tools, null, 2)).toMatchFileSnapshot("./__snapshots__/prompt-parity.snap");
  });

  it("a conversation reply turn receives the same", async () => {
    const agent = await t.agent({ instructions: "You are a parity agent." });
    await setAgentPromptSettings(t.h.sql, agent.id, { baseMode: "off" });
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hello");
    const bundle = await claim(conv.turn.id);
    expect(bundle.agent.instructions).toBe("You are a parity agent.");
    expect(bundle.tools).toEqual(await preFeatureManifest(agent.id));
  });
});
