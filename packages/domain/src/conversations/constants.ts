/** Spec 003 constants (research R9, data-model). Quoted from the design documents; enforced exactly. */

/** Pending (not yet delivered) messages a conversation may hold. */
export const MAX_PENDING_MESSAGES = 10;

/** The meter suggests a handoff note from this share of the model window. */
export const HANDOFF_SUGGEST_SHARE = 0.6;

/** Usable share of a `runtime_probe` / `assumed_default` window; the rest is kept for the reply. */
export const PROMPT_GUARD_SHARE = 0.9;

/** Tokens per character assumed before a conversation has a measured ratio (research R9). */
export const DEFAULT_TOKENS_PER_CHAR = 1 / 3;

/** Owner message text: 1–20,000 chars after trim. */
export const MESSAGE_TEXT_MIN = 1;
export const MESSAGE_TEXT_MAX = 20_000;

/** Conversation title: 1–120 chars after trim. */
export const TITLE_MIN = 1;
export const TITLE_MAX = 120;

/** Auto title: first 60 chars of the first message (whitespace collapsed, `…` if cut). */
export const AUTO_TITLE_CHARS = 60;

/** Handoff note: ≤ 20,000 chars. */
export const HANDOFF_NOTE_MAX = 20_000;
