import type { ClaimBundle } from "@nexus/contracts";
import { setAgentPromptSettings } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { makeContinuable, runPromptRow } from "../helpers/prompt-fixtures.js";
import { seedHandoffTurn, submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
  await t.stopRuntime(); // the claims are played by hand
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const claim = (id: string, jobKind: "start" | "continue" = "start") =>
  t.h.internal<ClaimBundle & { code?: string }>("POST", `/executions/${id}/claim`, { runnerId: `r-${jobKind}`, jobKind }, t.h.runtimeToken);

describe("claim-time assembly (spec 004, FR-003, R20)", () => {
  it("the first claim writes exactly one run_prompts row with the assembled prompt", async () => {
    const agent = await t.agent({ instructions: "Be brief." });
    const id = await submit(t.c, agent.id, "hello");
    const r = await claim(id);
    expect(r.status).toBe(200);
    expect(r.body.agent.memoryItems).toEqual([]);
    const rows = (await t.h.sql.query<Record<string, unknown>>("SELECT * FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows;
    expect(rows).toHaveLength(1);
    const row = rows[0] as Record<string, unknown>;
    expect(row).toMatchObject({ base_mode: "default", base_version: 1, system_text: r.body.agent.instructions, model_id: "scripted-1", reminders_enabled: true });
    expect(row["tool_keys_sent"]).toEqual(r.body.tools.map((x) => x.key));
    expect((row["tools_sent"] as Array<{ key: string }>).map((x) => x.key)).toEqual(r.body.tools.map((x) => x.key));
    expect(row["excerpt_chars"]).toBeGreaterThan(0);
    const layers = row["layers"] as { layers: Array<{ kind: string }>; totalTokens: number };
    expect(layers.layers.map((l) => l.kind)).toEqual(["base", "context", "instructions"]);
    expect(layers.totalTokens).toBeGreaterThan(300);
  });

  it("a paused run gets the same system text and tools on its continue claim, minus a tool that is no longer usable (F2)", async () => {
    const agent = await t.agent({ instructions: "STARTING", toolKeys: ["clock.now", "calculator.evaluate"] });
    const id = await submit(t.c, agent.id, "go");
    const first = await claim(id);
    expect(first.body.tools.map((x) => x.key).sort()).toEqual(["calculator.evaluate", "clock.now"]);
    await makeContinuable(t.h.sql, id);
    const cur = (await t.c.get<{ version: number }>(`/agents/${agent.id}`)).body;
    expect((await t.c.patch(`/agents/${agent.id}`, { ifVersion: cur.version, instructions: "CHANGED", toolKeys: ["clock.now"] })).status).toBe(200);
    const second = await claim(id, "continue");
    expect(second.status).toBe(200);
    expect(second.body.agent.instructions).toBe(first.body.agent.instructions);
    expect(second.body.agent.instructions.endsWith("STARTING")).toBe(true);
    expect(second.body.tools.map((x) => x.key)).toEqual(["clock.now"]);
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.run_prompts WHERE execution_id = $1", [id])).rows[0]?.n).toBe(1);
  });

  it("a handoff turn gets base off, instructions only and no tools (R24)", async () => {
    const agent = await t.agent({ instructions: "Write the note." });
    const id = await seedHandoffTurn(t.h, t.c, agent.id);
    const r = await claim(id);
    expect(r.status).toBe(200);
    expect(r.body.agent.instructions).toBe("Write the note.");
    expect(r.body.tools).toEqual([]);
    expect(await runPromptRow(t.h.sql, id)).toMatchObject({ base_mode: "off", base_version: null, system_text: "Write the note." });
  });

  it("an execution created before the row existed is claimed as before and no row is written", async () => {
    const agent = await t.agent({ instructions: "Old style." });
    const id = await submit(t.c, agent.id, "go");
    await claim(id);
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.run_prompts WHERE execution_id = $1", [id]);
    await makeContinuable(t.h.sql, id);
    const r = await claim(id, "continue");
    expect(r.status).toBe(200);
    expect(r.body.agent.instructions).toBe("Old style.");
    expect(r.body.tools.length).toBeGreaterThan(0);
    expect(await runPromptRow(t.h.sql, id)).toBeUndefined();
  });

  it("instructions that alone exceed the model window fail the execution with PROMPT_TOO_LARGE and no model call", async () => {
    const agent = await t.agent({ modelId: "scripted-small", instructions: "y".repeat(10_000) });
    await setAgentPromptSettings(t.h.sql, agent.id, { baseMode: "off" });
    const id = await submit(t.c, agent.id, "go");
    const r = await claim(id);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("PROMPT_TOO_LARGE");
    const detail = (await t.c.get<{ state: string; error: { code: string } }>(`/executions/${id}`)).body;
    expect(detail).toMatchObject({ state: "failed", error: { code: "PROMPT_TOO_LARGE" } });
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.execution_steps WHERE execution_id = $1", [id])).rows[0]?.n).toBe(0);
    expect(await runPromptRow(t.h.sql, id)).toBeUndefined();
  });

  it("a conversation send whose frame would not fit is refused 409 PROMPT_TOO_LARGE before a turn starts, counting the frame on the first send (R20, FR-006)", async () => {
    // window 2,000 tokens: the message alone fits (≈1,300 tokens) but not with the platform layers and the instructions
    const agent = await t.agent({ modelId: "scripted-small", instructions: "Short." });
    const text = "script:chat-basic " + "x".repeat(5_100);
    const r = await t.c.post<{ code: string; context: Record<string, unknown> }>(`/agents/${agent.id}/conversations`, { text, clientMessageId: crypto.randomUUID() });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("PROMPT_TOO_LARGE");
    expect(r.body.context).toMatchObject({ windowTokens: 2000, modelId: "scripted-small" });
    expect((await t.h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.conversations WHERE agent_id = $1", [agent.id])).rows[0]?.n).toBe(0);
    // the same message with base Off (nothing but "Short.") fits
    await setAgentPromptSettings(t.h.sql, agent.id, { baseMode: "off" });
    const ok = await t.c.post(`/agents/${agent.id}/conversations`, { text, clientMessageId: crypto.randomUUID() });
    expect(ok.status).toBe(201);
  });
});
