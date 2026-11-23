import type { ClaimBundle, ExecutionDetail, RunPromptRecord } from "@nexus/contracts";
import { BASE_PROMPT_VERSIONS } from "@nexus/domain";
import { createConversation, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { makeContinuable, publishBaseVersion } from "../helpers/prompt-fixtures.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const v1 = (BASE_PROMPT_VERSIONS[0] as (typeof BASE_PROMPT_VERSIONS)[number]);
const waitDone = async (id: string): Promise<ExecutionDetail> => {
  for (let i = 0; i < 300; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`execution ${id} did not finish`);
};
const promptOf = async (id: string): Promise<RunPromptRecord> => (await t.c.get<RunPromptRecord>(`/executions/${id}/prompt`)).body;
const contextLine = /Today: \w+, \d{4}-\d{2}-\d{2} \(.+?\)\./;

describe("every agent works carefully by default (V-P1)", () => {
  it("a pre-004-style agent and a new agent both get base v1 + the context line before the owner's instructions, unchanged at the end", async () => {
    const old = await t.agent({ instructions: "be brief" });
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.agent_prompt_settings WHERE agent_id = $1", [old.id]); // never had prompt settings
    const fresh = await t.agent({ instructions: "be brief" });
    for (const a of [old, fresh]) {
      const id = await submit(t.c, a.id, "script:prompt-echo hi");
      expect(await waitDone(id)).toMatchObject({ state: "completed", prompt: { baseMode: "default", baseVersion: 1 } });
      const p = await promptOf(id);
      expect(p.system.startsWith(v1.core + "\n")).toBe(true);
      expect(p.system).not.toContain("11. Before the task"); // memory rules only for a persistent agent
      expect(p.system.slice(v1.core.length + 1)).toMatch(new RegExp(`^${contextLine.source}\\n\\nbe brief$`));
      expect(p.layers.map((l) => l.kind)).toEqual(["base", "context", "instructions"]);
      expect((await t.h.sql.query<Record<string, unknown>>("SELECT base_version FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0]?.base_version).toBe(1);
    }
  });

  it("a persistent agent also gets the memory rules (FR-011)", async () => {
    const a = await t.agent({ instructions: "x", memoryMode: "persistent", toolKeys: ["clock.now", "memory.save", "memory.search"] });
    const id = await submit(t.c, a.id, "script:prompt-echo hi");
    await waitDone(id);
    expect((await promptOf(id)).system.startsWith(v1.core + "\n" + v1.memoryRules + "\n")).toBe(true);
  });

  it("the scripted reply knows today's date from the context line, with no clock tool call", async () => {
    const a = await t.agent({ instructions: "be brief" });
    const id = await submit(t.c, a.id, "script:prompt-echo hi");
    const done = await waitDone(id);
    const today = /Today: \w+, (\d{4}-\d{2}-\d{2})/.exec((await promptOf(id)).system)?.[1] ?? "";
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(done.result).toBe(`Today is ${today}.`);
    expect((await t.c.get<unknown[]>(`/executions/${id}/tool-invocations`)).body).toEqual([]);
  });

  it("the owner profile reaches the context line: the date in the profile zone and the address", async () => {
    expect((await t.c.patch("/settings", { profile: { timezone: "America/Sao_Paulo", addressAs: "Anderson" } })).status).toBe(200);
    try {
      const a = await t.agent({ instructions: "be brief" });
      const id = await submit(t.c, a.id, "script:prompt-echo hi");
      const done = await waitDone(id);
      const date = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      const system = (await promptOf(id)).system;
      expect(system).toContain(`(America/Sao_Paulo). Address the owner as "Anderson".`);
      expect(system).toContain(date);
      expect(done.result).toBe(`Today is ${date}.`);
    } finally {
      await t.c.patch("/settings", { profile: { timezone: null, addressAs: null } });
    }
  });

  it("a conversation turn behaves the same as a task", async () => {
    const a = await t.agent({ instructions: "be brief" });
    const conv = await createConversation(t.c, a.id, "script:prompt-echo hi");
    await waitForIdle(t.c, conv.conversation.id);
    const p = await promptOf(conv.turn.id);
    expect(p).toMatchObject({ baseMode: "default", baseVersion: 1 });
    expect(p.system.startsWith(v1.core + "\n")).toBe(true);
    expect(p.system.endsWith("\n\nbe brief")).toBe(true);
  });

  it("a newly published version applies to the next run of every agent; a run already started keeps its own", async () => {
    const a = await t.agent({ instructions: "be brief" });
    const b = await t.agent({ instructions: "other" });
    await t.stopRuntime(); // claims are played by hand so the paused run can be inspected
    const first = await submit(t.c, a.id, "go");
    const r1 = await t.h.internal<ClaimBundle>("POST", `/executions/${first}/claim`, { runnerId: "r1", jobKind: "start" }, t.h.runtimeToken);
    expect(r1.body.agent.instructions.startsWith(v1.core)).toBe(true);

    await publishBaseVersion(t.h.sql, { version: 2, core: "VERSION TWO core rules.", memoryRules: "VERSION TWO memory rules." });
    for (const agent of [a, b]) {
      const id = await submit(t.c, agent.id, "go");
      const r = await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: "r", jobKind: "start" }, t.h.runtimeToken);
      expect(r.body.agent.instructions.startsWith("VERSION TWO core rules.\nToday:")).toBe(true);
      expect((await promptOf(id)).baseVersion).toBe(2);
    }
    // the run that started on v1 keeps it when it continues
    await makeContinuable(t.h.sql, first);
    const again = await t.h.internal<ClaimBundle>("POST", `/executions/${first}/claim`, { runnerId: "r1b", jobKind: "continue" }, t.h.runtimeToken);
    expect(again.body.agent.instructions).toBe(r1.body.agent.instructions);
    expect((await promptOf(first)).baseVersion).toBe(1);
  });
});
