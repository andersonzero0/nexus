import type { ClaimBundle } from "@nexus/contracts";
import { createConversation, getConversation, seedRunningDesktopEnvironment, sendMessage, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const claim = async (id: string, runner = "claim-test"): Promise<ClaimBundle> => {
  const r = await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: runner, jobKind: "start" }, t.h.runtimeToken);
  expect(r.status).toBe(200);
  return r.body;
};
const text = (b: ClaimBundle["transcript"][number]): string => b.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("");

describe("claim bundle of a turn (R1, R13)", () => {
  it("carries the conversation: sealed earlier turns + this turn's entries, with this turn's own version", async () => {
    t.startRuntime();
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic first message");
    await waitForIdle(t.c, conv.conversation.id);
    await t.stopRuntime(); // the next turn stays queued so the test can claim it like a runner would
    const sent = await sendMessage(t.c, conv.conversation.id, "second message");
    const turnId = sent.turn?.id ?? "";
    const bundle = await claim(turnId);

    expect(bundle.execution.conversation).toEqual({ id: conv.conversation.id, turnNumber: 2, kind: "reply" });
    expect(bundle.transcript.map((e) => e.role)).toEqual(["user", "assistant", "user"]);
    expect(text(bundle.transcript[0] as never)).toBe("script:chat-basic first message");
    expect(text(bundle.transcript[1] as never)).toContain("Hello! I am a scripted agent");
    expect(text(bundle.transcript[2] as never)).toBe("second message");
    // the version belongs to THIS turn's own entries (one starting message), so the runtime appends as it does for a task
    expect(bundle.execution.transcriptVersion).toBe(1);
    expect(bundle.execution.task).toBe("second message");
    // window information for the runtime guard (R9)
    expect(bundle.model).toMatchObject({ contextWindow: 32_768, contextWindowSource: "provider", tokensPerChar: expect.any(Number) as number });
    // the turn is configured from its frozen snapshot (R13)
    expect(bundle.agent.instructions.startsWith("You work for the owner")).toBe(true);
    expect(bundle.agent.instructions.endsWith("\n\nYou are a test agent.")).toBe(true);
    expect(bundle.tools.map((x) => x.key).sort()).toEqual(["calculator.evaluate", "clock.now"]);
  });

  it("tells the runtime whether the model sees images (the catalog's vision flag; unknown means no)", async () => {
    t.startRuntime();
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic first message");
    await waitForIdle(t.c, conv.conversation.id);
    await t.stopRuntime();
    const first = await claim((await sendMessage(t.c, conv.conversation.id, "no vision yet")).turn?.id ?? "");
    expect(first.model.supportsVision).toBe(false);
    await t.h.sql.query("UPDATE nexus.model_catalog_entries SET supports_vision = true, vision_source = 'owner' WHERE model_id = $1", [first.model.modelId]);
    await waitForIdle(t.c, conv.conversation.id).catch(() => undefined);
    const second = await claim((await sendMessage(t.c, conv.conversation.id, "now it sees")).turn?.id ?? "", "claim-test-2");
    expect(second.model.supportsVision).toBe(true);
  });

  it("tells the agent which machines and resources it works on, by the names the owner gave them", async () => {
    const env = await seedRunningDesktopEnvironment(t.h.sql, { name: "Machine Main" });
    t.startRuntime();
    const agent = await t.agent({ toolKeys: ["clock.now", "browser.navigate"] });
    expect((await t.c.post("/grants", { agentId: agent.id, targetKind: "resource", resourceId: env.browser.id, capabilities: ["browser.navigate"] })).status).toBe(201);
    const conv = await createConversation(t.c, agent.id, "script:chat-basic hello");
    await waitForIdle(t.c, conv.conversation.id);
    await t.stopRuntime();
    const sent = await sendMessage(t.c, conv.conversation.id, "open Machine Main");
    const bundle = await claim(sent.turn?.id ?? "");
    expect(bundle.agent.instructions.endsWith("You are a test agent.")).toBe(true);
    expect(bundle.agent.instructions).toContain('Machine "Machine Main"');
    expect(bundle.agent.instructions).toMatch(/never a web page/);
  });

  it("skips turns the provider rejected as too long, and puts the handoff seed note first", async () => {
    t.startRuntime();
    const agent = await t.agent();
    const conv = await createConversation(t.c, agent.id, "script:chat-basic one");
    await waitForIdle(t.c, conv.conversation.id);
    await t.h.sql.query("UPDATE nexus.executions SET excluded_from_context = true WHERE conversation_id = $1", [conv.conversation.id]);
    await t.h.sql.query("UPDATE nexus.conversations SET seed_note = 'We decided to use plan B.' WHERE id = $1", [conv.conversation.id]);
    await t.stopRuntime();
    const sent = await sendMessage(t.c, conv.conversation.id, "two");
    const bundle = await claim(sent.turn?.id ?? "");
    expect(bundle.transcript).toHaveLength(2);
    expect(text(bundle.transcript[0] as never)).toBe("Handoff note from the previous conversation (written by you, reviewed by the owner):\n\nWe decided to use plan B.");
    expect(text(bundle.transcript[1] as never)).toBe("two");
  });

  it("a task's claim bundle is unchanged: no conversation, no window fields", async () => {
    await t.stopRuntime();
    const agent = await t.agent();
    const id = await submit(t.c, agent.id, "plain task");
    const bundle = await claim(id);
    expect(bundle.execution.conversation).toBeUndefined();
    expect(bundle.model.contextWindow).toBeUndefined();
    expect(bundle.model.contextWindowSource).toBeUndefined();
    expect(bundle.model.tokensPerChar).toBeUndefined();
    expect(bundle.transcript).toEqual([{ role: "user", content: [{ type: "text", text: "plain task" }] }]);
  });

  it("every claim of a turn, start and continue, uses the configuration frozen at its creation (R13)", async () => {
    t.startRuntime();
    const agent = await t.agent({ instructions: "Be brief.", toolKeys: ["clock.now", "calculator.evaluate"] });
    const conv = await createConversation(t.c, agent.id, "script:chat-basic frozen");
    await waitForIdle(t.c, conv.conversation.id);
    await t.stopRuntime();
    const sent = await sendMessage(t.c, conv.conversation.id, "again");
    // the owner edits the agent while the turn is queued: instructions change and a tool is removed
    const current = (await t.c.get<{ version: number }>(`/agents/${agent.id}`)).body;
    expect((await t.c.patch(`/agents/${agent.id}`, { ifVersion: current.version, instructions: "Be verbose.", toolKeys: ["clock.now"] })).status).toBe(200);
    const bundle = await claim(sent.turn?.id ?? "");
    expect(bundle.agent.instructions.endsWith("\n\nBe brief.")).toBe(true);
    expect(bundle.agent.instructions).not.toContain("Be verbose.");
    expect(bundle.tools.map((x) => x.key).sort()).toEqual(["clock.now"]); // the manifest can only shrink from the frozen list
    expect((await getConversation(t.c, conv.conversation.id)).status).toBe("replying");
  });
});
