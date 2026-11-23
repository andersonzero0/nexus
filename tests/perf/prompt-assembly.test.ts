import type { MemoryItem } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DATABASE, type Database } from "../../apps/control-plane/src/infra/db/client.js";
import { PromptAssemblyService } from "../../apps/control-plane/src/modules/prompt/prompt-assembly.service.js";
import { startConversationHarness, type ConversationHarness } from "../../apps/control-plane/test/helpers/conversation-harness.js";
import { giveAgentTools, seedFakeIntegration } from "../../apps/control-plane/test/helpers/prompt-fixtures.js";

/**
 * Spec 004, SC-007-adjacent budget: assembling the prompt (layers, memory selection, tool selection and the card) for an agent with 200
 * memory items and about 60 tools stays at or below 50 ms at p95 over at least 200 assemblies.
 */
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? Number.NaN;

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

describe("prompt assembly budget", () => {
  it("p95 ≤ 50 ms with 200 memory items and 60 tools over 200 assemblies", async () => {
    const owner = (await t.h.sql.query("SELECT id FROM nexus.local_users LIMIT 1")).rows[0]?.["id"] as string;
    const agent = await t.agent({ memoryMode: "persistent", toolKeys: ["clock.now", "calculator.evaluate", "memory.save", "memory.update", "memory.remove", "memory.search"] });
    for (let i = 0; i < 200; i++) {
      const r = await t.c.post<MemoryItem>(`/agents/${agent.id}/memory`, { content: `note ${String(i)}: when task ${String(i % 17)} uses tool ${String(i % 9)} remember the folder layout ${String(i)}`, type: i % 3 === 0 ? "lesson" : i % 3 === 1 ? "fact" : "preference" });
      expect(r.status).toBe(201);
    }
    const names = (p: string): string[] => Array.from({ length: 28 }, (_, i) => `${p}_${String(i).padStart(2, "0")}`);
    const a = await seedFakeIntegration(t.h.sql, owner, "Perf Sheets", names("sheet"));
    const b = await seedFakeIntegration(t.h.sql, owner, "Perf Mail", names("mail"));
    await giveAgentTools(t.h.sql, owner, agent.id, [...a.toolIds, ...b.toolIds]);

    const svc = t.h.app.get(PromptAssemblyService);
    const db = t.h.app.get<Database>(DATABASE);
    const input = { agentId: agent.id, ownerId: owner, memoryMode: "persistent" as const, resourceScope: null, instructions: "Be careful.", modelId: "scripted-1", window: { tokens: 8000, source: "provider" as never }, sampleText: "read the folder layout for task 3 with tool 4" };
    for (let i = 0; i < 10; i++) await svc.assembleForPreview(db, input); // warm up
    const ms: number[] = [];
    let last = await svc.assembleForPreview(db, input);
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      last = await svc.assembleForPreview(db, input);
      ms.push(performance.now() - t0);
    }
    expect(last.tools.length).toBeGreaterThan(0);
    console.log(`assembly p95 = ${p95(ms).toFixed(1)} ms over ${String(ms.length)} runs`);
    expect(p95(ms)).toBeLessThanOrEqual(50);
  }, 240_000);
});
