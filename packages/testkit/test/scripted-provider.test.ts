import { describe, expect, it } from "vitest";
import type { TranscriptEntry } from "@nexus/contracts";
import { ScriptedProvider, ScriptExhaustedError, scriptNameFromTranscript, transcriptChars, type Script } from "../src/index.js";

describe("ScriptedProvider", () => {
  it("replays turns deterministically and resolves stop reasons", () => {
    const p = ScriptedProvider.fromFile(new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname);
    const t1 = p.nextTurn();
    expect(t1.stopReason).toBe("tool_use");
    expect(t1.toolCalls.map((c) => c.name)).toEqual(["calculator.evaluate", "clock.now"]);
    expect(new Set(t1.toolCalls.map((c) => c.id)).size).toBe(2);
    expect(p.nextTurn().stopReason).toBe("end_turn");
    expect(() => p.nextTurn()).toThrow(ScriptExhaustedError);
  });
  it("is deterministic across instances", () => {
    const path = new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname;
    expect(ScriptedProvider.fromFile(path).nextTurn()).toEqual(ScriptedProvider.fromFile(path).nextTurn());
  });
  it("skip() fast-forwards past turns already taken, so a resumed run continues the script", () => {
    const path = new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname;
    expect(ScriptedProvider.fromFile(path).skip(1).nextTurn().stopReason).toBe("end_turn");
    expect(ScriptedProvider.fromFile(path).skip(0).nextTurn().stopReason).toBe("tool_use");
    expect(() => ScriptedProvider.fromFile(path).skip(99).nextTurn()).toThrow(ScriptExhaustedError);
  });
});

const user = (text: string): TranscriptEntry => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string): TranscriptEntry => ({ role: "assistant", content: [{ type: "text", text }] });
const provider = (script: Partial<Script> & Pick<Script, "turns">): ScriptedProvider => new ScriptedProvider({ name: "t", ...script });
const turn = (over: Record<string, unknown> = {}) => ({ toolCalls: [], usage: { inputTokens: 100, outputTokens: 20 }, ...over }) as never;

describe("script selection (spec 003)", () => {
  it("takes the first user text block that starts with script:<name>, skipping a handoff seed entry", () => {
    expect(scriptNameFromTranscript([user("Handoff note from the previous conversation: be brief"), user("script:chat-basic hello"), user("script:other x")])).toBe("chat-basic");
    expect(scriptNameFromTranscript([user("hello"), assistant("script:nope"), user("script:chat-tool go")])).toBe("chat-tool");
    expect(scriptNameFromTranscript([user("no script here")])).toBeUndefined();
    expect(scriptNameFromTranscript([user("script:Bad_Name x")])).toBeUndefined();
    expect(scriptNameFromTranscript([])).toBeUndefined();
  });
});

describe("conversation behaviours (spec 003)", () => {
  it("substitutes {{lastUser}} and {{userCount}}, trimmed to 200 chars", () => {
    const p = provider({ turns: [turn({ text: "you said: {{lastUser}} (#{{userCount}})" })] });
    const r = p.nextTurn({ transcript: [user("first"), assistant("a"), user("x".repeat(300))] });
    expect(r.text).toBe(`you said: ${"x".repeat(200)} (#2)`);
  });
  it("leaves text untouched when no input is given (tasks)", () => {
    expect(provider({ turns: [turn({ text: "{{lastUser}}" })] }).nextTurn().text).toBe("{{lastUser}}");
  });
  it("fails non-retryably with SCRIPT_CONTEXT_MISSING when a required string is absent", () => {
    const need = { text: "ok", requireInTranscript: ["blue whale"] };
    const missing = provider({ turns: [turn(need)] }).nextTurn({ transcript: [user("hello")] });
    expect(missing.error).toMatchObject({ code: "SCRIPT_CONTEXT_MISSING", retryable: false });
    const present = provider({ turns: [turn(need)] }).nextTurn({ transcript: [user("a blue whale")], system: "" });
    expect(present.error).toBeUndefined();
    const inToolResult = provider({ turns: [turn(need)] }).nextTurn({ transcript: [{ role: "tool", content: [{ type: "tool_result", toolCallId: "c", content: [{ type: "text", text: "blue whale" }] }] }] });
    expect(inToolResult.error).toBeUndefined();
  });
  it("usage \"transcript\": input = ceil(chars(transcript + system) / 4), output = ceil(chars(text) / 4)", () => {
    const p = provider({ turns: [turn({ text: "a".repeat(41), usage: "transcript" })] });
    const transcript = [user("b".repeat(100))];
    const r = p.nextTurn({ transcript, system: "s".repeat(21) });
    expect(transcriptChars(transcript, "s".repeat(21))).toBe(121);
    expect(r.usage).toEqual({ inputTokens: 31, outputTokens: 11 });
  });
  it("honours error.retryable (default true, as before)", () => {
    const a = provider({ turns: [turn({ error: { code: "X", message: "m" } })] }).nextTurn();
    expect(a.error?.retryable).toBe(true);
    const b = provider({ turns: [turn({ error: { code: "X", message: "m", retryable: false, status: 400 } })] }).nextTurn({ transcript: [] });
    expect(b.error).toMatchObject({ retryable: false, status: 400 });
  });
  it("returns the script's handoff text for a handoff turn without consuming a script turn", () => {
    const p = provider({ turns: [turn({ text: "one" }), turn({ text: "two" })], handoff: "NOTE: decided A, next B" });
    const h = p.nextTurn({ transcript: [user("script:t go")], kind: "handoff" });
    expect(h.text).toBe("NOTE: decided A, next B");
    expect(h.toolCalls).toEqual([]);
    expect(p.nextTurn({ transcript: [user("go")] }).text).toBe("one");
    expect(provider({ turns: [turn()] }).nextTurn({ transcript: [], kind: "handoff" }).text).toMatch(/Handoff note/);
  });
  it("emulates a provider that rejects a prompt that does not fit the window, without consuming the turn", () => {
    const p = provider({ turns: [turn({ text: "fits" })] });
    const big = [user("x".repeat(8000))]; // 2000 tokens
    const rejected = p.nextTurn({ transcript: big, window: 2000 });
    expect(rejected.error).toMatchObject({ code: "CONTEXT_WINDOW_EXCEEDED", retryable: false });
    expect(p.remaining).toBe(1);
    expect(p.nextTurn({ transcript: [user("x".repeat(7996))], window: 2000 }).text).toBe("fits");
    expect(provider({ turns: [turn({ text: "never rejected" })] }).nextTurn({ transcript: big }).error).toBeUndefined();
    expect(provider({ turns: [turn({ text: "unknown window" })] }).nextTurn({ transcript: big, window: null }).error).toBeUndefined();
  });
  it("every existing script behaves exactly as before with or without input", () => {
    const path = new URL("../scripts/clock-and-calculator.json", import.meta.url).pathname;
    const without = ScriptedProvider.fromFile(path).nextTurn();
    const withInput = ScriptedProvider.fromFile(path).nextTurn({ transcript: [user("calculate and tell the time")], system: "sys" });
    expect(withInput).toEqual(without);
    expect(without.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
  });
});

describe("context assertions and placeholders (spec 004, FR-063)", () => {
  const sys = "You work for the owner.\nToday: Monday, 2026-11-23 (UTC).\n\nBe brief.";
  const input = (over: Record<string, unknown> = {}) => ({ transcript: [user("hi")], system: sys, tools: ["clock.now", "fs.read"], ...over });

  it("requireInSystem / forbidInSystem: a miss fails the step non-retryably, naming the first miss", () => {
    const ok = provider({ turns: [turn({ requireInSystem: ["You work for the owner", "Today:"], forbidInSystem: ["secret"] })] }).nextTurn(input());
    expect(ok.error).toBeUndefined();
    const missing = provider({ turns: [turn({ requireInSystem: ["Today:", "[m1 lesson]", "other"] })] }).nextTurn(input());
    expect(missing.error).toMatchObject({ code: "SCRIPT_CONTEXT_MISSING", retryable: false });
    expect(missing.error?.message).toContain("[m1 lesson]");
    const forbidden = provider({ turns: [turn({ forbidInSystem: ["Be brief"] })] }).nextTurn(input());
    expect(forbidden.error).toMatchObject({ code: "SCRIPT_CONTEXT_MISSING", retryable: false });
    expect(forbidden.error?.message).toContain("Be brief");
  });

  it("requireTools / forbidTools check the received tool list", () => {
    expect(provider({ turns: [turn({ requireTools: ["fs.read"], forbidTools: ["tools.find"] })] }).nextTurn(input()).error).toBeUndefined();
    expect(provider({ turns: [turn({ requireTools: ["browser.read_page"] })] }).nextTurn(input()).error).toMatchObject({ code: "SCRIPT_CONTEXT_MISSING", retryable: false });
    const f = provider({ turns: [turn({ forbidTools: ["clock.now"] })] }).nextTurn(input());
    expect(f.error?.message).toContain("clock.now");
  });

  it("{{today}} comes from the Today: line of the system, empty when absent; also inside tool call input strings", () => {
    const t = provider({ turns: [turn({ text: "Today is {{today}}.", toolCalls: [{ name: "x", input: { when: "{{today}}", nested: { a: ["d={{today}}"] }, n: 1 } }] })] }).nextTurn(input());
    expect(t.text).toBe("Today is 2026-11-23.");
    expect(t.toolCalls[0]?.input).toEqual({ when: "2026-11-23", nested: { a: ["d=2026-11-23"] }, n: 1 });
    expect(provider({ turns: [turn({ text: "[{{today}}]" })] }).nextTurn(input({ system: "no line" })).text).toBe("[]");
  });

  it("{{lastOutputRef}} is the last ref \"o…\" of a tool_result text, empty when none", () => {
    const result = (text: string): TranscriptEntry => ({ role: "user", content: [{ type: "tool_result", toolCallId: "c", content: [{ type: "text", text }] }] });
    const t = provider({ turns: [turn({ toolCalls: [{ name: "output.read", input: { ref: "{{lastOutputRef}}" } }], text: "{{lastOutputRef}}" })] }).nextTurn(
      input({ transcript: [user("hi"), result('cut. Full output: ref "oAB12CD". Read more'), result('again ref "oZZ99YY".')] }),
    );
    expect(t.text).toBe("oZZ99YY");
    expect(t.toolCalls[0]?.input).toEqual({ ref: "oZZ99YY" });
    expect(provider({ turns: [turn({ text: "[{{lastOutputRef}}]" })] }).nextTurn(input()).text).toBe("[]");
  });

  it("without the new fields a script behaves exactly as before", () => {
    const t = provider({ turns: [turn({ text: "plain" })] }).nextTurn(input());
    expect(t).toMatchObject({ text: "plain", stopReason: "end_turn" });
    expect(t.error).toBeUndefined();
  });

  it("answers the platform's reminder note with a closing reply when the script has no turn left (spec 004)", () => {
    const provider = new ScriptedProvider({ name: "short", turns: [{ text: "done", toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 } }] });
    const transcript = [{ role: "user" as const, content: [{ type: "text" as const, text: "go" }] }];
    expect(provider.nextTurn({ transcript, system: "" }).text).toBe("done");
    expect(() => provider.nextTurn({ transcript, system: "" })).toThrow(/exhausted|Script/i);
    const withNote = [...transcript, { role: "user" as const, content: [{ type: "text" as const, text: "Platform note: your last action failed (X). Try another way." }] }];
    const closing = provider.nextTurn({ transcript: withNote, system: "" });
    expect(closing).toMatchObject({ stopReason: "end_turn", toolCalls: [] });
    expect(closing.text).toContain("not done");
  });
});
