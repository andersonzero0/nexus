import { PARAM_DESC_MAX, TOOLS_WINDOW_SHARE, TOOL_DESC_MAX } from "./constants.js";
import { estimateTokens } from "./estimate.js";
import { rank } from "./relevance.js";

/** The fields of a tool the model-facing projection reads. */
export interface ProjectableTool {
  readonly key: string;
  readonly kind: "global" | "resource" | "mcp";
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ProjectedTool {
  readonly key: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly kind: "global" | "resource" | "mcp";
}

/** The `resource` parameter a resource tool shows the model instead of `resourceId` (contracts/prompt-layers.md §6). */
export const RESOURCE_PARAM_SCHEMA = {
  type: "string",
  minLength: 1,
  maxLength: 200,
  description: "Name of the resource as listed in 'Where you work'. Omit it when only one is available.",
} as const;

/** Cut at the last space before the limit and add `…` (prompt-layers.md §6). A text within the limit is returned unchanged. */
export function shortenText(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = max - 1;
  const slice = text.slice(0, room);
  const space = slice.lastIndexOf(" ");
  return `${(space > 0 ? slice.slice(0, space) : slice).trimEnd()}…`;
}

function shortenSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(shortenSchema);
  if (schema === null || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
    if (k === "properties" && v !== null && typeof v === "object") {
      out[k] = Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([name, prop]) => {
          const shortened = shortenSchema(prop);
          if (shortened !== null && typeof shortened === "object" && typeof (shortened as Record<string, unknown>)["description"] === "string") {
            return [name, { ...(shortened as Record<string, unknown>), description: shortenText((shortened as Record<string, string>)["description"] as string, PARAM_DESC_MAX) }];
          }
          return [name, shortened];
        }),
      );
    } else {
      out[k] = shortenSchema(v);
    }
  }
  return out;
}

/**
 * The model-facing form of a tool (R7, FR-049–FR-054): a resource tool shows `resource` (a name) instead of `resourceId`; with
 * selection active the descriptions are shortened (tool ≤ 200 chars, each parameter ≤ 80, recursively); every other keyword is kept.
 */
export function projectTool(tool: ProjectableTool, opts: { readonly shorten: boolean }): ProjectedTool {
  let schema: Record<string, unknown> = { ...tool.inputSchema };
  if (tool.kind === "resource") {
    const props = { ...((schema["properties"] ?? {}) as Record<string, unknown>) };
    delete props["resourceId"];
    props["resource"] = { ...RESOURCE_PARAM_SCHEMA };
    schema = { ...schema, properties: props };
    if (Array.isArray(schema["required"])) schema["required"] = (schema["required"] as unknown[]).filter((r) => r !== "resourceId");
  }
  if (opts.shorten) schema = shortenSchema(schema) as Record<string, unknown>;
  return { key: tool.key, description: opts.shorten ? shortenText(tool.description, TOOL_DESC_MAX) : tool.description, inputSchema: schema, kind: tool.kind };
}

// ---- Selection (R13, FR-049–FR-054) ---------------------------------------------------------------------------------------------


/** A usable tool as selection sees it: its model-facing form is already projected (resource name, unshortened). */
export interface SelectableTool {
  readonly key: string;
  readonly kind: "global" | "resource" | "mcp";
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  /** `type:<resourceType>` | `integration:<id>` | `utility` | `memory`. */
  readonly group: string;
  /** Position in the built-in catalog: which tools of a group lead when only some of it fits. Absent = last. */
  readonly order?: number;
}

export interface GroupText {
  readonly group: string;
  /** What the group is about, for relevance: resource names, generic lines, notes, integration line, tool names. */
  readonly text: string;
}

export interface SelectionInput {
  /** Every usable tool, in key order. */
  readonly tools: readonly SelectableTool[];
  readonly persistent: boolean;
  readonly pinned: readonly string[];
  /** The task input or the conversation's first owner message. */
  readonly request: string;
  readonly groupTexts: readonly GroupText[];
  readonly limitCount: number;
  readonly limitTokens: number;
  readonly windowTokens: number | null;
  readonly selectionEnabled: boolean;
  /** Estimated size of the aids that would be offered (they count toward the size budget, not toward the count). */
  readonly aidTokens?: { readonly toolsFind: number; readonly outputRead: number };
}

export type ToolWhy = "all" | "platform_pin" | "pinned" | "group";
export interface SelectedTool {
  readonly key: string;
  readonly why: ToolWhy;
  readonly group: string;
  readonly tokens: number;
}
export interface LeftOut {
  readonly key: string;
  readonly reason: "group_not_selected" | "over_budget" | "pin_not_permitted";
}
export interface SelectionResult {
  readonly sent: readonly SelectedTool[];
  readonly leftOut: readonly LeftOut[];
  /** Platform aids to offer with the tools (`tools.find` / `output.read`); `resources.list` is decided by the card. */
  readonly aids: readonly string[];
  /** False = every usable tool is sent unshortened (within limit, or selection off). */
  readonly active: boolean;
  readonly totalTokens: number;
}

const toolTokens = (t: SelectableTool, shorten: boolean): number => {
  const p = projectTool(t, { shorten });
  return estimateTokens(JSON.stringify(p));
};

/**
 * Which tools the model is sent (FR-049–FR-051). Within the owner's limits, or with selection off, every usable tool goes out as is.
 * Over the limits: platform pins (`memory.*` for persistent agents), the owner's pins, then WHOLE groups in order of relevance to the
 * request (ties: the card's order), a group that does not fit is skipped and the next one tried; a built-in resource group that
 * does not fit whole still sends its leading tools (catalog order) as far as they fit. Pure and deterministic.
 */
export function selectTools(input: SelectionInput): SelectionResult {
  const aidFind = input.aidTokens?.toolsFind ?? 0;
  const aidRead = input.aidTokens?.outputRead ?? 0;
  const windowCap = input.windowTokens === null ? Number.POSITIVE_INFINITY : Math.floor(TOOLS_WINDOW_SHARE * input.windowTokens);
  const budget = Math.min(input.limitTokens, windowCap);
  const nonGlobal = (keys: Iterable<string>): boolean => [...keys].some((k) => input.tools.find((t) => t.key === k)?.kind !== "global");
  const fullTokens = input.tools.reduce((n, t) => n + toolTokens(t, false), 0);
  const within = !input.selectionEnabled || (input.tools.length <= input.limitCount && fullTokens + (nonGlobal(input.tools.map((t) => t.key)) ? aidRead : 0) <= budget);
  if (within) {
    const sent = input.tools.map((t): SelectedTool => ({ key: t.key, why: "all", group: t.group, tokens: toolTokens(t, false) }));
    const aids = nonGlobal(sent.map((s) => s.key)) ? ["output.read"] : [];
    return { sent, leftOut: [], aids, active: false, totalTokens: sent.reduce((n, s) => n + s.tokens, 0) + (aids.length > 0 ? aidRead : 0) };
  }

  // over the limits: tools are sent shortened, so sizes below are the shortened ones
  const byKey = new Map(input.tools.map((t) => [t.key, t]));
  const chosen = new Map<string, SelectedTool>();
  const leftOut: LeftOut[] = [];
  let tokens = aidFind; // `tools.find` is offered whenever something is left out; reserve its size first
  const add = (t: SelectableTool, why: ToolWhy): boolean => {
    const cost = toolTokens(t, true);
    if (chosen.size + 1 > input.limitCount || tokens + cost > budget) return false;
    chosen.set(t.key, { key: t.key, why, group: t.group, tokens: cost });
    tokens += cost;
    return true;
  };
  if (input.persistent) for (const t of input.tools) if (t.key.startsWith("memory.")) if (!add(t, "platform_pin")) leftOut.push({ key: t.key, reason: "over_budget" });
  for (const key of input.pinned) {
    const t = byKey.get(key);
    if (!t) { leftOut.push({ key, reason: "pin_not_permitted" }); continue; }
    if (!chosen.has(key) && !add(t, "pinned")) leftOut.push({ key, reason: "over_budget" });
  }
  const groups = [...new Set(input.tools.filter((t) => !chosen.has(t.key)).map((t) => t.group))];
  const order = new Map(input.groupTexts.map((g, i) => [g.group, i]));
  const ranked = rank(
    input.request,
    groups.map((g, i) => ({ id: g, ref: (order.get(g) ?? input.groupTexts.length + i) + 1, type: "fact" as const, text: input.groupTexts.find((x) => x.group === g)?.text ?? g, lastConfirmedAt: 0 })),
  );
  for (const r of ranked) {
    const members = input.tools.filter((t) => t.group === r.item.id && !chosen.has(t.key));
    const size = members.reduce((n, t) => n + toolTokens(t, true), 0);
    const fits = chosen.size + members.length <= input.limitCount && tokens + size <= budget;
    if (fits) { for (const t of members) add(t, "group"); continue; }
    // does not fit whole: an MCP group is skipped (its tools have no lead); a built-in resource group still sends the tools
    // that lead it in catalog order, as many as fit, so the model is never left without a way to act on a resource it was given
    if (members.some((t) => t.kind !== "resource")) continue;
    const lead = [...members].sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
    for (const t of lead) if (!add(t, "group")) break;
  }
  const partial = new Set(input.tools.filter((t) => chosen.has(t.key)).map((t) => t.group));
  for (const t of input.tools) if (!chosen.has(t.key) && !leftOut.some((l) => l.key === t.key)) leftOut.push({ key: t.key, reason: partial.has(t.group) ? "over_budget" : "group_not_selected" });
  const sent = input.tools.filter((t) => chosen.has(t.key)).map((t) => chosen.get(t.key) as SelectedTool);
  const aids = [...(leftOut.length > 0 ? ["tools.find"] : []), ...(nonGlobal(sent.map((s) => s.key)) ? ["output.read"] : [])];
  return { sent, leftOut, aids, active: true, totalTokens: sent.reduce((n, s) => n + s.tokens, 0) + (aids.includes("output.read") ? aidRead : 0) + (aids.includes("tools.find") ? aidFind : 0) };
}

/** Reduction step for window pressure: drops the lowest-ranked group of the tools actually sent (`tool_groups_dropped:n`). */
export function dropLastGroup(sentKeys: readonly string[], groupOf: (key: string) => string, protectedKeys: ReadonlySet<string>): { readonly keys: readonly string[]; readonly dropped: number } | null {
  const groups = [...new Set(sentKeys.filter((k) => !protectedKeys.has(k)).map(groupOf))];
  const last = groups[groups.length - 1];
  if (last === undefined) return null;
  const keys = sentKeys.filter((k) => protectedKeys.has(k) || groupOf(k) !== last);
  return { keys, dropped: sentKeys.length - keys.length };
}
