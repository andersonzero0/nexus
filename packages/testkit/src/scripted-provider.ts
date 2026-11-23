import { readFileSync } from "node:fs";
import type { TranscriptEntry } from "@nexus/contracts";
import { z } from "zod";

/**
 * Deterministic scripted model provider (T057). A script is a list of model "turns"; each call to
 * `nextTurn()` replays the next one. Enabled in the runtime by `NEXUS_DEV_SCRIPTED_PROVIDER=1`.
 */
export const ScriptToolCallSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default({}),
});

export const ScriptTurnSchema = z.object({
  text: z.string().optional(),
  toolCalls: z.array(ScriptToolCallSchema).default([]),
  stopReason: z.enum(["end_turn", "tool_use", "max_tokens", "refusal"]).optional(),
  /** `"transcript"` (spec 003): input = ceil(chars(sent transcript + system) / 4), output = ceil(chars(text) / 4). */
  usage: z
    .union([z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }), z.literal("transcript")])
    .default({ inputTokens: 100, outputTokens: 20 }),
  /** Simulated provider failure for this turn (exercises StepLoop retries). `retryable` defaults to true. */
  error: z.object({ status: z.number().int().optional(), code: z.string(), message: z.string(), retryable: z.boolean().optional() }).optional(),
  /** Artificial latency, for cancellation tests. */
  delayMs: z.number().int().nonnegative().optional(),
  /** Spec 003: strings that must appear in the sent transcript text, else the step fails with `SCRIPT_CONTEXT_MISSING` (proves context delivery). */
  requireInTranscript: z.array(z.string().min(1)).optional(),
  /** Spec 004: each string must appear in the received system text; a miss fails the step with `SCRIPT_CONTEXT_MISSING`. */
  requireInSystem: z.array(z.string().min(1)).optional(),
  /** Spec 004: no string may appear in the received system text. */
  forbidInSystem: z.array(z.string().min(1)).optional(),
  /** Spec 004: each key must be in the received tool list. */
  requireTools: z.array(z.string().min(1)).optional(),
  /** Spec 004: no key may be in the received tool list. */
  forbidTools: z.array(z.string().min(1)).optional(),
});

export const ScriptSchema = z.object({
  name: z.string().min(1),
  turns: z.array(ScriptTurnSchema).min(1),
  /** Spec 003: text returned for a `handoff` turn (does not consume a script turn). */
  handoff: z.string().optional(),
  /** Spec 003: how long a `handoff` turn takes (so a test can observe "generating"). */
  handoffDelayMs: z.number().int().nonnegative().max(60_000).optional(),
});

export type Script = z.infer<typeof ScriptSchema>;
export type ScriptTurn = z.infer<typeof ScriptTurnSchema>;
export interface ResolvedTurn extends Omit<ScriptTurn, "usage" | "error"> {
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "refusal";
  usage: { inputTokens: number; outputTokens: number };
  error?: { status?: number | undefined; code: string; message: string; retryable: boolean };
}

/** What the scripted engine knows about the request it is answering (spec 003). All optional: tasks pass nothing. */
export interface TurnInput {
  readonly transcript: readonly TranscriptEntry[];
  readonly system?: string;
  /** Spec 004: keys of the tools offered with this step, in order (the CURRENT list, including tools found earlier in the run). */
  readonly tools?: readonly string[];
  /** When present, emulates a provider that rejects prompts that do not fit this window. */
  readonly window?: number | null;
  readonly kind?: "reply" | "handoff";
}

const SCRIPT_PREFIX = /^script:([a-z0-9-]{1,64})(?:\s|$)/;

/** The script named by the first `user` text block of the transcript that starts with `script:<name>` (spec 003). */
export function scriptNameFromTranscript(transcript: readonly TranscriptEntry[]): string | undefined {
  for (const entry of transcript) {
    if (entry.role !== "user") continue;
    for (const block of entry.content) {
      if (block.type !== "text") continue;
      const name = SCRIPT_PREFIX.exec(block.text)?.[1];
      if (name) return name;
    }
  }
  return undefined;
}

const blockChars = (b: TranscriptEntry["content"][number]): number => {
  switch (b.type) {
    case "text": return b.text.length;
    case "tool_call": return b.name.length + JSON.stringify(b.input ?? {}).length;
    case "tool_result": return b.content.reduce((n, c) => n + (c.type === "text" ? c.text.length : c.dataBase64.length), 0);
    case "opaque": return JSON.stringify(b.data ?? null).length;
  }
};

/** chars(sent transcript + system): the size the emulated provider "sees". */
export const transcriptChars = (transcript: readonly TranscriptEntry[], system = ""): number =>
  system.length + transcript.reduce((n, e) => n + e.content.reduce((m, b) => m + blockChars(b), 0), 0);

const transcriptText = (transcript: readonly TranscriptEntry[]): string =>
  transcript.flatMap((e) => e.content.map((b) => (b.type === "text" ? b.text : b.type === "tool_result" ? b.content.map((c) => (c.type === "text" ? c.text : "")).join("\n") : b.type === "tool_call" ? `${b.name} ${JSON.stringify(b.input ?? {})}` : ""))).join("\n");

const userTexts = (transcript: readonly TranscriptEntry[]): string[] =>
  transcript.filter((e) => e.role === "user").flatMap((e) => e.content.flatMap((b) => (b.type === "text" ? [b.text] : [])));

const clip = (s: string): string => s.slice(0, 200);

/** True when the last entry of the transcript is the platform's reminder note (`Platform note: …`, spec 004 FR-048). */
const endsWithPlatformNote = (transcript: readonly TranscriptEntry[]): boolean => {
  const last = transcript[transcript.length - 1];
  return last?.role === "user" && last.content.some((b) => b.type === "text" && b.text.startsWith("Platform note:"));
};

/** `YYYY-MM-DD` of the `Today:` context line of the received system text; empty when absent (spec 004). */
const todayOf = (system: string): string => /(?:^|\n)Today: [A-Za-z]+, (\d{4}-\d{2}-\d{2}) /.exec(system)?.[1] ?? "";

/** The last `ref "o…"` found in a tool result text of the sent transcript; empty when none (spec 004). */
const lastOutputRef = (transcript: readonly TranscriptEntry[]): string => {
  let found = "";
  for (const e of transcript) {
    for (const b of e.content) {
      if (b.type !== "tool_result") continue;
      for (const c of b.content) {
        if (c.type !== "text") continue;
        for (const m of c.text.matchAll(/ref "(o[0-9A-Za-z]+)"/g)) found = m[1] ?? found;
      }
    }
  }
  return found;
};

const substitute = (text: string, transcript: readonly TranscriptEntry[], system = ""): string => {
  const users = userTexts(transcript);
  return text
    .replaceAll("{{lastUser}}", clip(users[users.length - 1] ?? ""))
    .replaceAll("{{userCount}}", String(users.length))
    .replaceAll("{{today}}", todayOf(system))
    .replaceAll("{{lastOutputRef}}", lastOutputRef(transcript));
};

const substituteDeep = (v: unknown, transcript: readonly TranscriptEntry[], system: string): unknown => {
  if (typeof v === "string") return substitute(v, transcript, system);
  if (Array.isArray(v)) return v.map((x) => substituteDeep(x, transcript, system));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, substituteDeep(x, transcript, system)]));
  return v;
};

export class ScriptExhaustedError extends Error {
  constructor(name: string) {
    super(`Scripted provider "${name}" has no more turns`);
    this.name = "ScriptExhaustedError";
  }
}

export class ScriptedProvider {
  private index = 0;

  constructor(readonly script: Script) {}

  static fromFile(path: string): ScriptedProvider {
    return new ScriptedProvider(ScriptSchema.parse(JSON.parse(readFileSync(path, "utf8"))));
  }

  get remaining(): number {
    return this.script.turns.length - this.index;
  }

  /**
   * Returns the next turn; the stop reason defaults to `tool_use` when tool calls exist, else `end_turn`.
   * With `input` (conversations), placeholders, `requireInTranscript`, transcript-sized usage, the emulated window and handoff
   * text apply; without it the behaviour is exactly the original one.
   */
  nextTurn(input?: TurnInput): ResolvedTurn {
    if (input) {
      const chars = transcriptChars(input.transcript, input.system ?? "");
      const sent = Math.ceil(chars / 4);
      if (input.window !== undefined && input.window !== null && sent >= input.window) {
        return {
          toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 0, outputTokens: 0 },
          error: { status: 400, code: "CONTEXT_WINDOW_EXCEEDED", message: `prompt of about ${String(sent)} tokens exceeds the context window of ${String(input.window)}`, retryable: false },
        };
      }
      if (input.kind === "handoff") {
        const text = this.script.handoff ?? "Handoff note (scripted): the conversation so far, decisions taken and next steps.";
        return { text, toolCalls: [], stopReason: "end_turn", usage: { inputTokens: sent, outputTokens: Math.ceil(text.length / 4) }, ...(this.script.handoffDelayMs ? { delayMs: this.script.handoffDelayMs } : {}) };
      }
    }
    const turn = this.script.turns[this.index];
    if (!turn && input && endsWithPlatformNote(input.transcript)) {
      // spec 004: a run that ends right after a failed or denied action earns one platform note and so one more model step. Scripts written
      // before reminders end with their last turn; the note is answered with this fixed closing reply instead of failing the run.
      const text = "Understood: that action did not succeed, so the work is not done.";
      return { text, toolCalls: [], stopReason: "end_turn", usage: { inputTokens: Math.ceil(transcriptChars(input.transcript, input.system ?? "") / 4), outputTokens: Math.ceil(text.length / 4) } };
    }
    if (!turn) throw new ScriptExhaustedError(this.script.name);
    this.index++;
    const calls = turn.toolCalls.map((c, i) => ({
      ...c,
      id: c.id ?? `call_${String(this.index)}_${String(i)}`,
      ...(input ? { input: substituteDeep(c.input, input.transcript, input.system ?? "") as Record<string, unknown> } : {}),
    }));
    const stopReason = turn.stopReason ?? (calls.length > 0 ? "tool_use" : "end_turn");
    const { usage: scriptedUsage, error: scriptedError, requireInTranscript: required, requireInSystem, forbidInSystem, requireTools, forbidTools, ...rest } = turn;
    const text = turn.text !== undefined && input ? substitute(turn.text, input.transcript, input.system ?? "") : turn.text;
    const usage = scriptedUsage === "transcript"
      ? { inputTokens: Math.ceil(transcriptChars(input?.transcript ?? [], input?.system ?? "") / 4), outputTokens: Math.ceil((text ?? "").length / 4) }
      : scriptedUsage;
    const base = { ...rest, ...(text !== undefined ? { text } : {}), toolCalls: calls, stopReason, usage };
    if (input && required) {
      const haystack = transcriptText(input.transcript);
      const missing = required.filter((needle) => !haystack.includes(needle));
      if (missing.length > 0) {
        return { ...base, error: { code: "SCRIPT_CONTEXT_MISSING", message: `The sent transcript does not contain: ${missing.join(", ")}`, retryable: false } };
      }
    }
    if (input) {
      const system = input.system ?? "";
      const tools = input.tools ?? [];
      const miss =
        requireInSystem?.find((n) => !system.includes(n)) !== undefined ? `The sent system text does not contain: ${requireInSystem.find((n) => !system.includes(n)) ?? ""}`
        : forbidInSystem?.find((n) => system.includes(n)) !== undefined ? `The sent system text contains: ${forbidInSystem.find((n) => system.includes(n)) ?? ""}`
        : requireTools?.find((k) => !tools.includes(k)) !== undefined ? `The sent tool list does not contain: ${requireTools.find((k) => !tools.includes(k)) ?? ""}`
        : forbidTools?.find((k) => tools.includes(k)) !== undefined ? `The sent tool list contains: ${forbidTools.find((k) => tools.includes(k)) ?? ""}`
        : undefined;
      if (miss !== undefined) return { ...base, error: { code: "SCRIPT_CONTEXT_MISSING", message: miss, retryable: false } };
    }
    return scriptedError ? { ...base, error: { ...scriptedError, retryable: scriptedError.retryable ?? true } } : base;
  }

  reset(): void {
    this.index = 0;
  }

  /** Fast-forwards past turns the model already took (a `continue` job resumes a run that is mid-script). */
  skip(turns: number): this {
    this.index = Math.min(this.script.turns.length, this.index + Math.max(0, turns));
    return this;
  }
}
