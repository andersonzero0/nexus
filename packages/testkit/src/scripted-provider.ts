import { readFileSync } from "node:fs";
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
  usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }).default({ inputTokens: 100, outputTokens: 20 }),
  /** Simulated provider failure for this turn (exercises StepLoop retries). */
  error: z.object({ status: z.number().int().optional(), code: z.string(), message: z.string() }).optional(),
  /** Artificial latency, for cancellation tests. */
  delayMs: z.number().int().nonnegative().optional(),
});

export const ScriptSchema = z.object({ name: z.string().min(1), turns: z.array(ScriptTurnSchema).min(1) });

export type Script = z.infer<typeof ScriptSchema>;
export type ScriptTurn = z.infer<typeof ScriptTurnSchema>;
export interface ResolvedTurn extends ScriptTurn {
  stopReason: "end_turn" | "tool_use" | "max_tokens" | "refusal";
}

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

  /** Returns the next turn; the stop reason defaults to `tool_use` when tool calls exist, else `end_turn`. */
  nextTurn(): ResolvedTurn {
    const turn = this.script.turns[this.index];
    if (!turn) throw new ScriptExhaustedError(this.script.name);
    this.index++;
    const calls = turn.toolCalls.map((c, i) => ({ ...c, id: c.id ?? `call_${String(this.index)}_${String(i)}` }));
    return { ...turn, toolCalls: calls, stopReason: turn.stopReason ?? (calls.length > 0 ? "tool_use" : "end_turn") };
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
