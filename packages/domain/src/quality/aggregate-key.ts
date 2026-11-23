/** Spec 004, FR-061/062: one aggregate row per (agent, owner-zone end day, base mode, base version, model). */
export interface AggregateKey {
  readonly agentId: string;
  /** `YYYY-MM-DD` in the owner's time zone. */
  readonly day: string;
  readonly baseMode: "default" | "custom" | "off" | "unknown";
  readonly baseVersion: number;
  readonly modelId: string;
}

export interface AggregateKeyInput {
  readonly agentId: string;
  readonly endedAt: Date;
  readonly timezone: string;
  /** `null` when the run has no `run_prompts` row. */
  readonly run: { readonly baseMode: "default" | "custom" | "off"; readonly baseVersion: number | null; readonly modelId: string } | null;
  /** Model of the execution, used when there is no run prompt. */
  readonly modelId: string;
}

/** The day of `at` in `timezone` as `YYYY-MM-DD`. */
export function dayIn(at: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (t: string): string => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function aggregateKeyOf(i: AggregateKeyInput): AggregateKey {
  const day = dayIn(i.endedAt, i.timezone);
  if (!i.run) return { agentId: i.agentId, day, baseMode: "unknown", baseVersion: 0, modelId: i.modelId };
  return { agentId: i.agentId, day, baseMode: i.run.baseMode, baseVersion: i.run.baseMode === "off" ? 0 : (i.run.baseVersion ?? 0), modelId: i.run.modelId };
}

export const keyString = (k: AggregateKey): string => `${k.agentId}|${k.day}|${k.baseMode}|${String(k.baseVersion)}|${k.modelId}`;
