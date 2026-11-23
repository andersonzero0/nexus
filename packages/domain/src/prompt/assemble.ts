import type { ContextWindowSource } from "@nexus/contracts";
import { EXCERPT_DEFAULT_CHARS, EXCERPT_MAX_TOKENS, EXCERPT_WINDOW_SHARE } from "./constants.js";
import { estimatePromptTokens, estimateTokens, limitTokens } from "./estimate.js";

export type PromptLayerKind = "base" | "context" | "card" | "memory" | "instructions";

export interface ToolLeftOutEntry {
  readonly key: string;
  readonly reason: "group_not_selected" | "over_budget" | "pin_not_permitted" | "not_usable";
  readonly detail?: string;
}

export interface AssembleToolInput {
  /** Model-facing manifest as sent (already projected and, when selection is active, shortened). */
  readonly sent: readonly unknown[];
  readonly leftOut: readonly ToolLeftOutEntry[];
  /** Platform aids (`tools.find`, `output.read`, `resources.list`) offered with this run. */
  readonly aids: readonly string[];
}

export interface AssembleInput {
  /** Layer 1 (`null` when the base is Off): base text and the context line that follows it. */
  readonly base: { readonly text: string; readonly contextLine: string } | null;
  /** Layer 2 (the resource card) or `null`. */
  readonly card: string | null;
  /** Layer 3 (the memory layer) or `null`, with the refs of the items it carries. */
  readonly memory: { readonly text: string; readonly refs: readonly number[] } | null;
  /** Layer 4: the owner's text, verbatim. May be empty. Never shortened. */
  readonly instructions: string;
  readonly tools: AssembleToolInput;
  readonly window: { readonly tokens: number | null; readonly source: ContextWindowSource | null };
  /** The first user entry of the request (task text or the conversation's first message) counts toward the fit check. */
  readonly firstUserEntry: string;
  /** Budget reductions applied in order while the request does not fit. Later stories fill them. */
  readonly reductionSteps?: readonly ReductionStep[];
}

/** The mutable part of an assembly that reduction steps may shrink. Base, context line and instructions are never in it. */
export interface ReductionState {
  readonly card: string | null;
  readonly memory: { readonly text: string; readonly refs: readonly number[] } | null;
  readonly tools: AssembleToolInput;
}

export interface ReductionResult {
  readonly state: ReductionState;
  /** Recorded in `reductions`, e.g. `memory_trimmed:2`. */
  readonly label: string;
}

/** One reduction family. Called repeatedly while the request does not fit; returns `null` when it cannot shrink further. */
export type ReductionStep = (state: ReductionState) => ReductionResult | null;

export interface AssembleResult {
  readonly system: string;
  readonly layers: readonly { readonly kind: PromptLayerKind; readonly tokens: number; readonly text: string }[];
  readonly totalTokens: number;
  readonly memoryRefs: readonly number[];
  readonly card: string | null;
  readonly memory: { readonly text: string; readonly refs: readonly number[] } | null;
  readonly toolsSent: readonly unknown[];
  readonly toolsLeftOut: readonly ToolLeftOutEntry[];
  readonly aids: readonly string[];
  readonly reductions: readonly string[];
  readonly excerptChars: number;
  readonly fits: boolean;
  readonly estimateTokens: number;
  readonly limitTokens: number | null;
}

/** Research R16: `4 × min(800, floor(0.10 × window))` chars; an unknown window keeps 3,200. */
export function excerptCharsFor(windowTokens: number | null): number {
  if (windowTokens === null || windowTokens <= 0) return EXCERPT_DEFAULT_CHARS;
  return 4 * Math.min(EXCERPT_MAX_TOKENS, Math.floor(EXCERPT_WINDOW_SHARE * windowTokens));
}

export function joinSystem(parts: { base: AssembleInput["base"]; card: string | null; memory: string | null; instructions: string }): string {
  const baseBlock = parts.base ? parts.base.text + "\n" + parts.base.contextLine : null;
  return [baseBlock, parts.card, parts.memory, parts.instructions === "" ? null : parts.instructions].filter((p): p is string => p !== null).join("\n\n");
}

function measure(input: AssembleInput, state: ReductionState): { system: string; estimate: number; limit: number | null } {
  const system = joinSystem({ base: input.base, card: state.card, memory: state.memory?.text ?? null, instructions: input.instructions });
  const chars = system.length + JSON.stringify(state.tools.sent).length + input.firstUserEntry.length;
  return { system, estimate: estimatePromptTokens(chars, 1 / 3), limit: limitTokens(input.window.tokens, input.window.source) };
}

/**
 * The single pure assembler behind claim, preview and Test (SC-006). No model call, no clock and no randomness: every input,
 * including "today" (inside `contextLine`), is passed in. Base and instructions are never shortened (FR-005).
 */
export function assemblePrompt(input: AssembleInput): AssembleResult {
  let state: ReductionState = { card: input.card, memory: input.memory, tools: input.tools };
  const reductions: string[] = [];
  let m = measure(input, state);
  const fitsNow = (): boolean => m.limit === null || m.estimate < m.limit;
  for (const step of input.reductionSteps ?? []) {
    while (!fitsNow()) {
      const r = step(state);
      if (!r) break;
      state = r.state;
      reductions.push(r.label);
      m = measure(input, state);
    }
    if (fitsNow()) break;
  }
  const layers: { kind: PromptLayerKind; tokens: number; text: string }[] = [];
  if (input.base) {
    layers.push({ kind: "base", tokens: estimateTokens(input.base.text), text: input.base.text });
    layers.push({ kind: "context", tokens: estimateTokens(input.base.contextLine), text: input.base.contextLine });
  }
  if (state.card !== null) layers.push({ kind: "card", tokens: estimateTokens(state.card), text: state.card });
  if (state.memory !== null) layers.push({ kind: "memory", tokens: estimateTokens(state.memory.text), text: state.memory.text });
  if (input.instructions !== "") layers.push({ kind: "instructions", tokens: estimateTokens(input.instructions), text: input.instructions });
  return {
    system: m.system,
    layers,
    totalTokens: layers.reduce((n, l) => n + l.tokens, 0),
    memoryRefs: state.memory?.refs ?? [],
    card: state.card,
    memory: state.memory,
    toolsSent: state.tools.sent,
    toolsLeftOut: state.tools.leftOut,
    aids: state.tools.aids,
    reductions,
    excerptChars: excerptCharsFor(input.window.tokens),
    fits: fitsNow(),
    estimateTokens: m.estimate,
    limitTokens: m.limit,
  };
}
