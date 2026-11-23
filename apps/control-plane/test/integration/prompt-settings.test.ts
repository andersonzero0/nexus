import type { AgentPromptSettings, BasePromptVersion, ConversationEvent, ExecutionDetail, RunPromptRecord } from "@nexus/contracts";
import { BASE_PROMPT_VERSIONS, customCopyText } from "@nexus/domain";
import { createConversation, getConversation, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { publishBaseVersion } from "../helpers/prompt-fixtures.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const v1 = (BASE_PROMPT_VERSIONS[0] as (typeof BASE_PROMPT_VERSIONS)[number]);
const get = async (id: string) => (await t.c.get<AgentPromptSettings>(`/agents/${id}/prompt-settings`)).body;
const patch = (id: string, body: unknown) => t.c.patch<AgentPromptSettings & { code?: string; detail?: string; issues?: Array<{ path: string[] }> }>(`/agents/${id}/prompt-settings`, body);
const waitDone = async (id: string): Promise<ExecutionDetail> => {
  for (let i = 0; i < 300; i++) {
    const d = (await t.c.get<ExecutionDetail>(`/executions/${id}`)).body;
    if (["completed", "failed", "cancelled"].includes(d.state)) return d;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("did not finish");
};
const systemOf = async (executionId: string): Promise<string> => (await t.c.get<RunPromptRecord>(`/executions/${executionId}/prompt`)).body.system;
const runEcho = async (agentId: string, script = "script:prompt-echo hi"): Promise<string> => {
  const id = await submit(t.c, agentId, script);
  await waitDone(id);
  return id;
};

describe("agent prompt settings (FR-014–FR-018)", () => {
  it("no row = all defaults, current default version 1, rev 1", async () => {
    const a = await t.agent({ instructions: "be brief" });
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.agent_prompt_settings WHERE agent_id = $1", [a.id]);
    expect(await get(a.id)).toEqual({
      baseMode: "default", customText: null, customBasedOnVersion: null, currentDefaultVersion: 1, newerDefault: null, remindersEnabled: true,
      memory: { lessonReview: false, ceiling: 200 }, tools: { selectionEnabled: true, limitCount: 12, limitTokens: 1500, pinned: [] }, rev: 1,
    });
    expect((await t.c.get(`/agents/${crypto.randomUUID()}/prompt-settings`)).status).toBe(404);
  });

  it("Custom without a stored copy starts from a copy of the current default; edits apply to the next run", async () => {
    const a = await t.agent({ instructions: "be brief" });
    const r = await patch(a.id, { baseMode: "custom" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ baseMode: "custom", customText: customCopyText(v1, false), customBasedOnVersion: 1, rev: 1 });
    const edited = customCopyText(v1, false).replace("3. Do only what was asked", "3. Do exactly and only what was asked");
    expect((await patch(a.id, { customText: edited })).body).toMatchObject({ customText: edited, rev: 2 });
    const system = await systemOf(await runEcho(a.id));
    expect(system.startsWith(edited + "\nToday:")).toBe(true);
    expect(system).toContain("Do exactly and only what was asked");
    expect(system.endsWith("\n\nbe brief")).toBe(true);
    expect((await t.c.get<RunPromptRecord>(`/executions/${await runEcho(a.id)}/prompt`)).body).toMatchObject({ baseMode: "custom", baseVersion: 1 });
  });

  it("an empty Custom text is refused with CUSTOM_BASE_EMPTY pointing to Off", async () => {
    const a = await t.agent();
    const r = await patch(a.id, { baseMode: "custom", customText: "   " });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe("CUSTOM_BASE_EMPTY");
    expect(r.body.detail).toMatch(/Off/);
    expect((await get(a.id)).baseMode).toBe("default");
  });

  it("switching away from Custom keeps the text and switching back restores it", async () => {
    const a = await t.agent();
    await patch(a.id, { baseMode: "custom", customText: "MY OWN RULES" });
    expect((await patch(a.id, { baseMode: "default" })).body).toMatchObject({ baseMode: "default", customText: "MY OWN RULES" });
    expect((await patch(a.id, { baseMode: "off" })).body).toMatchObject({ baseMode: "off", customText: "MY OWN RULES" });
    expect((await patch(a.id, { baseMode: "custom" })).body).toMatchObject({ baseMode: "custom", customText: "MY OWN RULES" });
  });

  it("Off: the next run has no base and no context line, while the instructions remain", async () => {
    const a = await t.agent({ instructions: "only me" });
    await patch(a.id, { baseMode: "off" });
    const id = await runEcho(a.id, "script:prompt-echo-off hi");
    expect(await waitDone(id)).toMatchObject({ state: "completed", result: "No base prompt here.", prompt: { baseMode: "off", baseVersion: null } });
    expect(await systemOf(id)).toBe("only me");
  });

  it("a stale rev is refused with VERSION_CONFLICT", async () => {
    const a = await t.agent();
    expect((await patch(a.id, { remindersEnabled: false })).body.rev).toBe(1);
    expect((await patch(a.id, { remindersEnabled: true, rev: 1 })).body.rev).toBe(2); // the current rev is accepted
    const stale = await patch(a.id, { remindersEnabled: false, rev: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("VERSION_CONFLICT");
    expect((await get(a.id)).remindersEnabled).toBe(true); // the stale change was not applied
    expect((await patch(a.id, { remindersEnabled: false, rev: (await get(a.id)).rev })).status).toBe(200);
  });

  it("out-of-range values and unknown or non-assignable pins are VALIDATION_FAILED", async () => {
    const a = await t.agent();
    for (const body of [{ memory: { ceiling: 9 } }, { memory: { ceiling: 1001 } }, { tools: { limitCount: 0 } }, { tools: { limitCount: 65 } }, { tools: { limitTokens: 199 } }, { tools: { limitTokens: 20001 } }, { tools: { pinned: Array.from({ length: 21 }, (_, i) => `fs.read${String(i)}`) } }]) {
      const r = await patch(a.id, body);
      expect([400, 422]).toContain(r.status);
      expect(r.body.code).toBe("VALIDATION_FAILED");
    }
    const unknown = await patch(a.id, { tools: { pinned: ["no.such.tool"] } });
    expect(unknown.body.code).toBe("VALIDATION_FAILED");
    const ok = await patch(a.id, { tools: { pinned: ["clock.now"], limitCount: 5, limitTokens: 800 }, memory: { ceiling: 50, lessonReview: true } });
    expect(ok.body).toMatchObject({ tools: { pinned: ["clock.now"], limitCount: 5, limitTokens: 800, selectionEnabled: true }, memory: { ceiling: 50, lessonReview: true } });
  });

  it("every change is audited with mode from/to and the hash of the custom text, never the text", async () => {
    const a = await t.agent();
    await patch(a.id, { baseMode: "custom", customText: "SECRET-LOOKING RULES xyz" });
    const rows = (await t.h.sql.query<Record<string, unknown>>("SELECT details FROM nexus.audit_records WHERE action = 'agent.prompt_settings_changed' AND target_id = $1", [a.id])).rows;
    expect(rows).toHaveLength(1);
    const d = rows[0]?.["details"] as { modeFrom: string; modeTo: string; customTextSha256: string };
    expect(d).toMatchObject({ modeFrom: "default", modeTo: "custom" });
    expect(d.customTextSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(rows)).not.toContain("xyz");
  });

  it("a newer default leaves a Custom agent unchanged and shows a notice, which can be dismissed until the next version", async () => {
    const a = await t.agent({ instructions: "mine" });
    await patch(a.id, { baseMode: "custom", customText: "CUSTOM RULES" });
    const before = await systemOf(await runEcho(a.id));
    await publishBaseVersion(t.h.sql, { version: 2, core: "V2 core", memoryRules: "V2 memory" });
    expect((await get(a.id)).newerDefault).toMatchObject({ version: 2 });
    expect(await systemOf(await runEcho(a.id))).toBe(before);
    const dismissed = await t.c.post<AgentPromptSettings>(`/agents/${a.id}/prompt-settings/dismiss-notice`, {});
    expect(dismissed.status).toBe(200);
    expect(dismissed.body.newerDefault).toBeNull();
    expect((await t.c.post<AgentPromptSettings>(`/agents/${a.id}/prompt-settings/dismiss-notice`, {})).body.newerDefault).toBeNull(); // idempotent
    await publishBaseVersion(t.h.sql, { version: 3, core: "V3 core", memoryRules: "V3 memory" });
    expect((await get(a.id)).newerDefault).toMatchObject({ version: 3 });
    const cur = (await t.c.get<BasePromptVersion>("/base-prompts/current")).body;
    expect(cur).toMatchObject({ version: 3, coreText: "V3 core" });
    expect((await t.c.get<BasePromptVersion>("/base-prompts/1")).body).toMatchObject({ version: 1, coreText: v1.core, tokens: { core: 349, withMemoryRules: 476 } });
    expect((await t.c.get("/base-prompts/99")).status).toBe(404);
  });

  it("a mode change during a conversation produces an agent_changed note with the aspect prompt", async () => {
    const a = await t.agent({ instructions: "chat" });
    const conv = await createConversation(t.c, a.id, "script:chat-basic hello");
    await waitForIdle(t.c, conv.conversation.id);
    await patch(a.id, { baseMode: "off" });
    await sendMessage(t.c, conv.conversation.id, "again");
    await waitForIdle(t.c, conv.conversation.id);
    const events = (await t.c.get<ConversationEvent[]>(`/conversations/${conv.conversation.id}/events?afterSeq=0&limit=200`)).body;
    const note = events.find((e) => e.type === "note.added" && (e.payload as { kind?: string }).kind === "agent_changed");
    expect(note?.payload).toMatchObject({ kind: "agent_changed", aspects: expect.arrayContaining(["prompt"]) as string[] });
    expect((await getConversation(t.c, conv.conversation.id)).pending).toEqual([]);
  });
});
