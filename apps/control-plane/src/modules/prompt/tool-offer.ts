import { TOOL_CATALOG, toolGroupOf, type ToolLeftOut, type ToolManifestEntry } from "@nexus/contracts";
import { describeResourceTypeLabel, estimateTokens, orderCardEntries, projectTool, selectTools, type CardEntry, type GroupText, type SelectableTool, type SelectedTool } from "@nexus/domain";
import type { ResolvedTool } from "../agents/tool-resolution.service.js";
import type { EffectivePromptSettings } from "./prompt-context.service.js";

/** What the model is offered besides the instructions: the tools it may call and the platform aids (spec 004, R13). */
export interface ToolOffer {
  /** Usable tools sent, model-facing (resource name parameter; shortened when selection is active). */
  readonly tools: ToolManifestEntry[];
  /** Platform aids offered with this run (`tools.find`, `output.read`, `resources.list`). */
  readonly aidKeys: string[];
  readonly aidManifests: ToolManifestEntry[];
  readonly leftOut: ToolLeftOut[];
  /** Sent tools with the reason they were chosen (preview). */
  readonly sent: readonly SelectedTool[];
  readonly selectionActive: boolean;
  /** Group of every usable tool, for the reduction step and the preview. */
  readonly groupOf: ReadonlyMap<string, string>;
  /** Keys chosen before `tools.find` added any (stored in the conversation frame). */
  readonly chosenKeys: string[];
}

const AID_KEYS = ["tools.find", "output.read", "resources.list"] as const;

/** Manifest of an aid as the model sees it, from the catalog (aids are not rows the owner assigns). */
export function aidManifest(key: string): ToolManifestEntry | undefined {
  const t = TOOL_CATALOG.find((x) => x.key === key && "platformAid" in x && x.platformAid);
  return t ? { ...projectTool({ key: t.key, kind: "global", description: t.description, inputSchema: t.inputSchema }, { shorten: false }) } : undefined;
}

/** Catalog position of each built-in tool: the tools that lead a resource group when only some of it fits. */
const CATALOG_ORDER: ReadonlyMap<string, number> = new Map(TOOL_CATALOG.map((t, i) => [t.key as string, i]));

const selectable = (r: ResolvedTool): SelectableTool => ({
  key: r.tool.key,
  kind: r.tool.kind as SelectableTool["kind"],
  description: r.tool.description,
  inputSchema: r.tool.inputSchema,
  group: toolGroupOf({ key: r.tool.key, kind: r.tool.kind as "global" | "resource" | "mcp", resourceType: r.tool.resourceType, integrationId: r.tool.integrationId }),
  ...(CATALOG_ORDER.has(r.tool.key) ? { order: CATALOG_ORDER.get(r.tool.key) as number } : {}),
});

/** What each group is about, for the relevance ranking: resource names and notes, the integration's line, tool names. In card order. */
function groupTexts(tools: readonly SelectableTool[], cards: readonly CardEntry[]): GroupText[] {
  const text = new Map<string, string[]>();
  const add = (g: string, s: string | null | undefined): void => { if (s) text.set(g, [...(text.get(g) ?? []), s]); };
  const order: string[] = [];
  for (const e of orderCardEntries(cards)) {
    const g = e.type === "mcp_server" ? (e.integrationId ? `integration:${e.integrationId}` : null) : `type:${e.type}`;
    if (g === null) continue;
    if (!order.includes(g)) order.push(g);
    add(g, e.name);
    add(g, e.machineName);
    add(g, describeResourceTypeLabel(e.type));
    add(g, e.ownerNote);
    add(g, e.integration?.derivedLine);
  }
  for (const t of tools) {
    if (!order.includes(t.group)) order.push(t.group);
    add(t.group, t.key.replaceAll(/[._]/g, " "));
    add(t.group, t.description);
  }
  return order.map((g) => ({ group: g, text: (text.get(g) ?? []).join(" ") }));
}

export interface OfferInput {
  readonly resolved: readonly ResolvedTool[];
  readonly cards: readonly CardEntry[];
  readonly handoff: boolean;
  readonly persistent: boolean;
  readonly request: string;
  readonly windowTokens: number | null;
  readonly settings: EffectivePromptSettings;
  /** A conversation frame's earlier choice (still filtered to usable): keeps the tool list stable between turns. */
  readonly forced?: { readonly keys: readonly string[]; readonly found: readonly string[] } | undefined;
  /** Tools found earlier in this conversation (`tools.find`): offered again when they are still usable. */
  readonly carryFound?: readonly string[] | undefined;
  /** The card left entries out: `resources.list` is offered too. */
  readonly cardNeedsList: boolean;
}

/** Decides the tools and aids of one run or turn. Pure given its inputs. */
export function buildToolOffer(i: OfferInput): ToolOffer {
  if (i.handoff) return { tools: [], aidKeys: [], aidManifests: [], leftOut: [], sent: [], selectionActive: false, groupOf: new Map(), chosenKeys: [] };
  const usable = i.resolved.filter((r) => r.usable);
  const tools = usable.map(selectable);
  const groupOf = new Map(tools.map((t) => [t.key, t.group]));
  const aidTokens = { toolsFind: estimateTokens(JSON.stringify(aidManifest("tools.find") ?? {})), outputRead: estimateTokens(JSON.stringify(aidManifest("output.read") ?? {})) };

  let sentKeys: string[];
  let sent: SelectedTool[];
  let leftOut: ToolLeftOut[];
  let active: boolean;
  let aids: string[];
  if (i.forced) {
    const still = new Set(tools.map((t) => t.key));
    const keys = [...new Set([...i.forced.keys, ...i.forced.found])].filter((k) => still.has(k));
    sentKeys = tools.filter((t) => keys.includes(t.key)).map((t) => t.key);
    sent = sentKeys.map((k) => ({ key: k, why: "group", group: groupOf.get(k) ?? "utility", tokens: 0 }));
    leftOut = tools.filter((t) => !sentKeys.includes(t.key)).map((t) => ({ key: t.key, reason: "group_not_selected" as const }));
    active = leftOut.length > 0;
    aids = [...(leftOut.length > 0 ? ["tools.find"] : []), ...(tools.some((t) => sentKeys.includes(t.key) && t.kind !== "global") ? ["output.read"] : [])];
  } else {
    const r = selectTools({
      tools, persistent: i.persistent, pinned: i.settings.pinnedToolKeys, request: i.request, groupTexts: groupTexts(tools, i.cards), limitCount: i.settings.toolLimitCount,
      limitTokens: i.settings.toolLimitTokens, windowTokens: i.windowTokens, selectionEnabled: i.settings.toolSelectionEnabled, aidTokens,
    });
    sentKeys = r.sent.map((s) => s.key);
    sent = [...r.sent];
    leftOut = r.leftOut.map((l) => ({ key: l.key, reason: l.reason }));
    active = r.active;
    aids = [...r.aids];
  }
  const chosenKeys = [...sentKeys];
  for (const k of i.carryFound ?? []) {
    if (!sentKeys.includes(k) && groupOf.has(k)) {
      sentKeys.push(k);
      leftOut = leftOut.filter((l) => l.key !== k);
    }
  }
  if (i.cardNeedsList) aids.push("resources.list");
  const byKey = new Map(usable.map((r) => [r.tool.key, r]));
  const manifests = sentKeys.flatMap((k) => {
    const r = byKey.get(k);
    return r ? [{ ...projectTool({ key: r.tool.key, kind: r.tool.kind as ToolManifestEntry["kind"], description: r.tool.description, inputSchema: r.tool.inputSchema }, { shorten: active }) }] : [];
  });
  const aidKeys = AID_KEYS.filter((k) => aids.includes(k));
  return { tools: manifests, aidKeys, aidManifests: aidKeys.flatMap((k) => { const m = aidManifest(k); return m ? [m] : []; }), leftOut, sent, selectionActive: active, groupOf, chosenKeys };
}

/** The model-facing manifest of tools by key (for a continue claim and `tools.find`): shortened exactly like the original selection. */
export function manifestOf(r: ResolvedTool, shorten: boolean): ToolManifestEntry {
  return { ...projectTool({ key: r.tool.key, kind: r.tool.kind as ToolManifestEntry["kind"], description: r.tool.description, inputSchema: r.tool.inputSchema }, { shorten }) };
}
