import type { PromptPreview, RunPromptRecord, ToolSummary } from "@nexus/contracts";
import { seedRunningDesktopEnvironment } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { giveAgentTools, seedFakeIntegration } from "../helpers/prompt-fixtures.js";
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

const names = (p: string): string[] => Array.from({ length: 15 }, (_, i) => `${p}_${String(i).padStart(2, "0")}`);
async function overLimitAgent() {
  const env = await seedRunningDesktopEnvironment(t.h.sql, { name: `Sel Machine ${Math.random().toString(36).slice(2, 7)}` });
  const a = await t.agent({ memoryMode: "persistent", toolKeys: ["desktop.screenshot", "desktop.mouse", "desktop.keyboard", "memory.save", "memory.update", "memory.remove", "memory.search"] });
  await t.c.post("/grants", { agentId: a.id, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view", "desktop.input"] });
  const sheets = await seedFakeIntegration(t.h.sql, owner, `Sheets ${Math.random().toString(36).slice(2, 6)}`, names("sheet"));
  const mail = await seedFakeIntegration(t.h.sql, owner, `Mail ${Math.random().toString(36).slice(2, 6)}`, names("mail"));
  await giveAgentTools(t.h.sql, owner, a.id, [...sheets.toolIds, ...mail.toolIds]);
  return { a, sheets, mail };
}
const runRow = async (agentId: string, text = "take a screenshot"): Promise<{ id: string; row: Record<string, unknown> }> => {
  const id = await submit(t.c, agentId, text);
  await t.h.internal("POST", `/executions/${id}/claim`, { runnerId: "sel", jobKind: "start" }, t.h.runtimeToken);
  const row = (await t.h.sql.query<Record<string, unknown>>("SELECT * FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0] as Record<string, unknown>;
  await t.c.post(`/executions/${id}/cancel`, {}); // frees the machine for the next run of the same agent
  return { id, row };
};
const preview = async (agentId: string, sampleRequest = "take a screenshot"): Promise<PromptPreview> => (await t.c.post<PromptPreview>(`/agents/${agentId}/prompt/preview`, { sampleRequest })).body;

describe("tool selection (V-P7)", () => {
  it("an agent over the limit gets the desktop group, the memory pins and the aids; the integrations are left out, and the preview says the same", async () => {
    const { a } = await overLimitAgent();
    const { row } = await runRow(a.id);
    const sent = row["tool_keys_sent"] as string[];
    expect([...sent].sort()).toEqual(["desktop.keyboard", "desktop.mouse", "desktop.screenshot", "memory.remove", "memory.save", "memory.search", "memory.update"]);
    expect([...(row["aids"] as string[])].sort()).toEqual(["output.read", "tools.find"]);
    expect(row["selection_active"]).toBe(true);
    const left = row["tools_left_out"] as Array<{ key: string; reason: string }>;
    expect(left).toHaveLength(30);
    expect(left.every((l) => l.reason === "group_not_selected" && l.key.startsWith("mcp."))).toBe(true);
    const p = await preview(a.id);
    expect(p.tools.sent.filter((s) => s.why !== "aid").map((s) => s.key).sort()).toEqual([...sent].sort());
    expect(p.tools.sent.filter((s) => s.why === "aid").map((s) => s.key).sort()).toEqual(["output.read", "tools.find"]);
    expect(p.tools.selectionActive).toBe(true);
    expect(p.tools.leftOut).toHaveLength(30);
    expect(p.tools.sent.find((s) => s.key === "memory.save")?.why).toBe("platform_pin");
    expect(p.tools.sent.find((s) => s.key === "desktop.mouse")).toMatchObject({ why: "group", group: "type:desktop" });
  });

  it("the model-facing tools are shortened, the aids carry their own manifests, and the schemas stay complete", async () => {
    const { a } = await overLimitAgent();
    const id = await submit(t.c, a.id, "go");
    const bundle = (await t.h.internal<{ tools: Array<{ key: string; description: string; inputSchema: Record<string, unknown> }> }>("POST", `/executions/${id}/claim`, { runnerId: "sel2", jobKind: "start" }, t.h.runtimeToken)).body;
    expect(bundle.tools.map((x) => x.key)).toEqual(expect.arrayContaining(["tools.find", "output.read", "desktop.mouse"]));
    for (const tool of bundle.tools) expect(tool.description.length).toBeLessThanOrEqual(200);
    const mouse = bundle.tools.find((x) => x.key === "desktop.mouse");
    expect(JSON.stringify(mouse?.inputSchema)).toContain("\"action\"");
    expect(JSON.stringify(mouse?.inputSchema)).not.toContain("resourceId");
  });

  it("pinning an integration tool, raising the limit or switching selection off changes what is sent next", async () => {
    const { a, sheets } = await overLimitAgent();
    const keysOf = async (): Promise<{ keys: string[]; p: PromptPreview }> => { const p = await preview(a.id); return { keys: p.tools.sent.filter((x) => x.why !== "aid").map((x) => x.key), p }; };
    expect((await t.c.patch(`/agents/${a.id}/prompt-settings`, { tools: { pinned: [sheets.toolKeys[3]] } })).status).toBe(200);
    const pinned = await keysOf();
    expect(pinned.keys).toContain(sheets.toolKeys[3]);
    expect(pinned.keys).toHaveLength(8);
    expect(pinned.p.tools.sent.find((x) => x.key === sheets.toolKeys[3])?.why).toBe("pinned");
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { tools: { pinned: [], limitCount: 64, limitTokens: 20000 } });
    const wide = await keysOf();
    expect(wide.keys).toHaveLength(37);
    expect(wide.p.tools.selectionActive).toBe(false);
    expect(wide.p.tools.sent.filter((x) => x.why === "aid").map((x) => x.key)).toEqual(["output.read"]);
    await t.c.patch(`/agents/${a.id}/prompt-settings`, { tools: { limitCount: 12, limitTokens: 1500, selectionEnabled: false } });
    expect((await keysOf()).keys).toHaveLength(37);
  });

  it("an agent within the limit gets every usable tool, unshortened, and no tools.find", async () => {
    const a = await t.agent({ toolKeys: ["clock.now", "calculator.evaluate"] });
    const { row } = await runRow(a.id);
    expect((row["tool_keys_sent"] as string[]).sort()).toEqual(["calculator.evaluate", "clock.now"]);
    expect(row["aids"]).toEqual([]);
    expect(row["selection_active"]).toBe(false);
    expect(row["tools_left_out"]).toEqual([]);
  });

  it("GET /tools carries the group of every tool and never lists an aid", async () => {
    const list = (await t.c.get<ToolSummary[]>("/tools")).body;
    expect(list.find((x) => x.key === "desktop.mouse")?.group).toBe("type:desktop");
    expect(list.find((x) => x.key === "memory.save")?.group).toBe("memory");
    expect(list.find((x) => x.key === "clock.now")?.group).toBe("utility");
    expect(list.some((x) => ["tools.find", "output.read", "resources.list"].includes(x.key))).toBe(false);
    const record = (await t.c.get<RunPromptRecord>(`/executions/${(await runRow((await t.agent({ toolKeys: ["clock.now"] })).id)).id}/prompt`)).body;
    expect(record.toolsSent).toEqual(["clock.now"]);
  });
});
