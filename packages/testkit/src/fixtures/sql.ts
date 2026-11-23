/**
 * Minimal structural view of `pg.Pool` / `pg.Client` / a pg transaction client. Fixtures only need `query`, so the
 * testkit stays free of a `pg` dependency and of any import from `apps/*` (layer boundary).
 */
export interface SqlExecutor {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export function idOf(row: Record<string, unknown> | undefined, what: string): string {
  const id = row?.["id"];
  if (typeof id !== "string") throw new Error(`fixture: ${what} returned no id`);
  return id;
}

export interface AgentPromptSettingsPartial {
  readonly baseMode?: "default" | "custom" | "off";
  readonly customText?: string | null;
  readonly customBasedOnVersion?: number | null;
  readonly remindersEnabled?: boolean;
  readonly lessonReview?: boolean;
  readonly memoryCeiling?: number;
  readonly toolSelectionEnabled?: boolean;
  readonly toolLimitCount?: number;
  readonly toolLimitTokens?: number;
  readonly pinnedToolKeys?: readonly string[];
}

const SETTINGS_COLUMNS: ReadonlyArray<readonly [keyof AgentPromptSettingsPartial, string]> = [
  ["baseMode", "base_mode"],
  ["customText", "custom_text"],
  ["customBasedOnVersion", "custom_based_on_version"],
  ["remindersEnabled", "reminders_enabled"],
  ["lessonReview", "lesson_review"],
  ["memoryCeiling", "memory_ceiling"],
  ["toolSelectionEnabled", "tool_selection_enabled"],
  ["toolLimitCount", "tool_limit_count"],
  ["toolLimitTokens", "tool_limit_tokens"],
  ["pinnedToolKeys", "pinned_tool_keys"],
];

/** Upserts an `agent_prompt_settings` row (spec 004 R20): tests set base `off` before the settings REST exists. */
export async function setAgentPromptSettings(db: SqlExecutor, agentId: string, partial: AgentPromptSettingsPartial): Promise<void> {
  const cols: string[] = [];
  const vals: unknown[] = [];
  for (const [key, col] of SETTINGS_COLUMNS) {
    const v = partial[key];
    if (v === undefined) continue;
    cols.push(col);
    vals.push(v);
  }
  const insertCols = ["agent_id", ...cols].join(", ");
  const params = ["$1", ...cols.map((_, i) => `$${String(i + 2)}`)].join(", ");
  const updates = cols.length > 0 ? cols.map((c) => `${c} = EXCLUDED.${c}`).join(", ") + ", rev = nexus.agent_prompt_settings.rev + 1, updated_at = now()" : "updated_at = now()";
  await db.query(
    `INSERT INTO nexus.agent_prompt_settings (${insertCols}) VALUES (${params}) ON CONFLICT (agent_id) DO UPDATE SET ${updates}`,
    [agentId, ...vals],
  );
}
