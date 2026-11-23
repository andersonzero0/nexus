import { describeResourceType } from "@nexus/contracts";

/** The label the card shows for a resource type (e.g. `host folder`). */
export const describeResourceTypeLabel = (type: string): string => describeResourceType(type).label;
import { CARD_DESC_STEPS, CARD_MAX_TOKENS, CARD_NOTE_MIN } from "./constants.js";
import type { ReductionStep } from "./assemble.js";
import { estimateTokens } from "./estimate.js";
import { shortenText } from "./tool-selection.js";

/** One resource the agent can use, as the card lists it (spec 004, FR-022–FR-029). */
export interface CardEntry {
  readonly name: string;
  /** Resource type id (`desktop`, `host_filesystem`, `mcp_server`, …): the label and generic line come from the catalog. */
  readonly type: string;
  /** The machine (environment) the resource belongs to, or `null` for a resource that stands alone (host access, integrations). */
  readonly machineName: string | null;
  /** The owner's "when to use" note (≤ 200 chars), or null. */
  readonly ownerNote?: string | null | undefined;
  /** Integrations only: the integration's id, to relate a tool group to this entry. */
  readonly integrationId?: string | undefined;
  /** Integrations only: what the server says about itself (sanitized) and the owner switch. */
  readonly integration?: {
    readonly derivedLine: string | null;
    readonly useServerDescription: boolean;
    /** Up to 3 tool names, alphabetical (untrusted names are already bounded by storage). */
    readonly mainTools: readonly string[];
  } | undefined;
}

/** Kept for callers that only know names and types. */
export type AccessEntry = CardEntry;

export const CARD_HEADER =
  'Where you work. The owner refers to these by the names below. Each name is one of YOUR machines or resources, never a web page, a file or a search term: act on it with your tools, never look it up on the web. Pass the name in the tool\'s "resource" field.';

export interface CardResult {
  /** `null` when there are no entries: the platform adds no card. */
  readonly text: string | null;
  readonly tokens: number;
  /** Entries were left out: the model should be offered `resources.list`. */
  readonly needsResourcesList: boolean;
  readonly dropped: number;
  readonly reductions: readonly string[];
}

const codePoints = (s: string): number[] => Array.from(s.normalize("NFC")).map((c) => c.codePointAt(0) ?? 0);
/** Locale-independent order by code point after NFC (the card must be byte-stable for the same data). */
export function compareNames(a: string, b: string): number {
  const x = codePoints(a);
  const y = codePoints(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  return x.length - y.length;
}

interface Limits {
  /** Max chars of a description / derived line (null = whole). */
  readonly desc: number | null;
  /** Max chars of an owner note (null = whole). */
  readonly note: number | null;
}

const clip = (s: string, max: number | null): string => (max === null ? s : shortenText(s, max));

function entryLine(e: CardEntry, lim: Limits): string {
  const note = e.ownerNote && e.ownerNote.trim() !== "" ? ` Owner note: ${clip(e.ownerNote.trim(), lim.note)}` : "";
  const d = describeResourceType(e.type);
  if (e.type === "mcp_server" && e.integration?.useServerDescription && e.integration.derivedLine) {
    const tools = [...e.integration.mainTools].sort(compareNames).slice(0, 3);
    return `- "${e.name}" (${d.label}): server says: "${clip(e.integration.derivedLine, lim.desc)}"${tools.length > 0 ? ` Main tools: ${tools.join(", ")}.` : ""}${note}`;
  }
  return `- "${e.name}" (${d.label}): ${clip(d.line, lim.desc)}.${note}`;
}

/** Entries in the card's stable order: machines by name, resources by name inside a machine, then stand-alone ones by name. */
export function orderCardEntries(entries: readonly CardEntry[]): CardEntry[] {
  const byName = (a: CardEntry, b: CardEntry): number => compareNames(a.name, b.name) || compareNames(a.type, b.type);
  const machines = [...new Set(entries.filter((e) => e.machineName !== null).map((e) => e.machineName as string))].sort(compareNames);
  return [
    ...machines.flatMap((m) => entries.filter((e) => e.machineName === m).sort(byName)),
    ...entries.filter((e) => e.machineName === null).sort(byName),
  ];
}

function render(ordered: readonly CardEntry[], keep: number, lim: Limits): string {
  const shown = ordered.slice(0, keep);
  const lines: string[] = [CARD_HEADER];
  let currentMachine: string | null | undefined;
  for (const e of shown) {
    if (e.machineName !== currentMachine) {
      lines.push(e.machineName === null ? "Not on a machine:" : `Machine "${e.machineName}":`);
      currentMachine = e.machineName;
    }
    lines.push(entryLine(e, lim));
  }
  const dropped = ordered.length - keep;
  if (dropped > 0) lines.push(`(${String(dropped)} more resources are not listed. Call resources.list to see them.)`);
  return lines.join("\n");
}

/**
 * The resource card (layer 2). Budget ≤ 400 tokens by default: descriptions shorten to 80 then 40 chars, owner notes to 100 last, then
 * whole entries are dropped from the end of the stable order and a closing line says how many (R20). Pure and deterministic.
 */
export function fitCard(entries: readonly CardEntry[], budgetTokens: number = CARD_MAX_TOKENS): CardResult {
  if (entries.length === 0) return { text: null, tokens: 0, needsResourcesList: false, dropped: 0, reductions: [] };
  const ordered = orderCardEntries(entries);
  const n = ordered.length;
  const [d1 = 80, d2 = 40] = CARD_DESC_STEPS;
  const plans: Array<{ keep: number; lim: Limits }> = [
    { keep: n, lim: { desc: null, note: null } },
    { keep: n, lim: { desc: d1, note: null } },
    { keep: n, lim: { desc: d2, note: null } },
    { keep: n, lim: { desc: d2, note: CARD_NOTE_MIN } },
  ];
  for (let k = n - 1; k >= 0; k--) plans.push({ keep: k, lim: { desc: d2, note: CARD_NOTE_MIN } });
  let chosen = plans[plans.length - 1] as (typeof plans)[number];
  let text = render(ordered, chosen.keep, chosen.lim);
  for (const plan of plans) {
    const t = render(ordered, plan.keep, plan.lim);
    if (estimateTokens(t) <= budgetTokens) {
      chosen = plan;
      text = t;
      break;
    }
  }
  const dropped = n - chosen.keep;
  const reductions: string[] = [];
  if (chosen.lim.desc !== null || chosen.lim.note !== null) reductions.push("card_descriptions_shortened");
  if (dropped > 0) reductions.push(`card_entries_dropped:${String(dropped)}`);
  return { text, tokens: estimateTokens(text), needsResourcesList: dropped > 0, dropped, reductions };
}

/** At most this many resources are listed by `resources.list`. */
export const RESOURCES_LIST_MAX = 50;

/**
 * The lines `resources.list` returns: the card's own format (machine groups first, then stand-alone ones), without the header,
 * for at most 50 resources, with whole descriptions. `null` when nothing matches.
 */
export function listCardLines(entries: readonly CardEntry[], max: number = RESOURCES_LIST_MAX): string | null {
  if (entries.length === 0) return null;
  const ordered = orderCardEntries(entries);
  const shown = ordered.slice(0, max);
  const lines: string[] = [];
  let currentMachine: string | null | undefined;
  for (const e of shown) {
    if (e.machineName !== currentMachine) {
      lines.push(e.machineName === null ? "Not on a machine:" : `Machine "${e.machineName}":`);
      currentMachine = e.machineName;
    }
    lines.push(entryLine(e, { desc: null, note: null }));
  }
  if (ordered.length > shown.length) lines.push(`(${String(ordered.length - shown.length)} more match; narrow the list with "type" or "query".)`);
  return lines.join("\n");
}

/** The text of the card, or null when the agent has no resources (so its instructions stay exactly as written). */
export function renderCard(entries: readonly CardEntry[]): string | null {
  return fitCard(entries).text;
}

/**
 * Reduction step for the assembler (window pressure): refits the card to a budget smaller than what it takes now. Returns `null`
 * once nothing more can be dropped.
 */
export function cardReductionStep(entries: readonly CardEntry[]): ReductionStep {
  return (state) => {
    if (state.card === null) return null;
    const current = estimateTokens(state.card);
    const next = fitCard(entries, Math.max(0, current - 1));
    if (next.text === null || next.text === state.card) return null;
    return { state: { ...state, card: next.text }, label: next.reductions.at(-1) ?? "card_descriptions_shortened" };
  };
}
