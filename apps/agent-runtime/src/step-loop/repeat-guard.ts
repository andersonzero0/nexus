export type RepeatVerdict = "ok" | "nudge" | "stop";

/** One finished tool call as the guard sees it: what was asked and what came back (status and text). */
export interface FinishedCall {
  readonly toolKey: string;
  readonly input: unknown;
  readonly outcome: string;
}

/** Same-shaped JSON whatever the order of an object's keys. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Catches a model that asks for the same thing over and over and gets the same answer (a weak model stuck on an error page, say).
 * A step is the batch of calls of one model turn; steps are compared whole. The 3rd identical step in a row is a nudge (the
 * runtime tells the model the answer will not change), the 6th is a stop (the run ends with a clear error). Any step that
 * differs, in a call, its input or its result, starts the count again.
 */
export class RepeatGuard {
  private signature: string | null = null;
  private streak = 0;

  constructor(private readonly nudgeAt = 3, private readonly stopAt = 6) {}

  record(step: readonly FinishedCall[]): RepeatVerdict {
    if (step.length === 0) return "ok";
    const signature = step.map((c) => `${c.toolKey}\u0000${stable(c.input)}\u0000${c.outcome}`).join("\u0001");
    this.streak = signature === this.signature ? this.streak + 1 : 1;
    this.signature = signature;
    if (this.streak >= this.stopAt) return "stop";
    return this.streak === this.nudgeAt ? "nudge" : "ok";
  }
}
