import { createHash } from "node:crypto";

/** The settings that change what an agent receives (spec 004): hashed for the conversation's "agent changed" note (FR-020). */
export interface PromptSettingsView {
  readonly baseMode: string;
  readonly customText: string | null;
  readonly remindersEnabled: boolean;
  readonly lessonReview: boolean;
  readonly memoryCeiling: number;
  readonly toolSelectionEnabled: boolean;
  readonly toolLimitCount: number;
  readonly toolLimitTokens: number;
  readonly pinnedToolKeys: readonly string[];
}

/** Stable digest of the prompt settings: only equality matters, never the values (the custom text is hashed, not stored). */
export function promptSettingsDigest(s: PromptSettingsView): string {
  const canonical = JSON.stringify([
    s.baseMode,
    s.customText === null ? null : createHash("sha256").update(s.customText).digest("hex"),
    s.remindersEnabled, s.lessonReview, s.memoryCeiling, s.toolSelectionEnabled, s.toolLimitCount, s.toolLimitTokens, [...s.pinnedToolKeys].sort(),
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}
