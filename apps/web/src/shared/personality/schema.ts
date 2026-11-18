import { z } from "zod";

/** localStorage "nexus.personality" — default `{ enabled: true }`; invalid JSON or schema failure ⇒ default (never thrown). */
export const PersonalitySchema = z.object({ enabled: z.boolean() });
export type PersonalityState = z.infer<typeof PersonalitySchema>;
export const PERSONALITY_KEY = "nexus.personality";
export const DEFAULT_PERSONALITY: PersonalityState = { enabled: true };

export function readPersonality(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): PersonalityState {
  try {
    const raw = storage?.getItem(PERSONALITY_KEY) ?? null;
    if (raw === null) return DEFAULT_PERSONALITY;
    const parsed = PersonalitySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PERSONALITY;
  } catch {
    return DEFAULT_PERSONALITY;
  }
}

export function writePersonality(state: PersonalityState, storage: Pick<Storage, "setItem"> | undefined = safeStorage()): void {
  try {
    storage?.setItem(PERSONALITY_KEY, JSON.stringify(state));
  } catch {
    /* private mode / quota: the choice lasts for this page only */
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
