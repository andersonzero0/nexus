import type { ApprovalPolicy, Grant, GrantRestrictions } from "@nexus/contracts";
import { CAPABILITY_CATALOG, type CapabilityDefinition } from "@nexus/contracts";
import type { Block, EnvironmentBlock } from "./types";

/**
 * Connections = bundled active grants (data-model §2.3). Derived only from `GET /grants?active=true` and the blocks; there is never a
 * client-only connection, and the key never contains a grant id (a PATCH returns a new id).
 *   conn:<agentId>:env:<envId>      all active grants of one agent on the resources of one machine (1–n members)
 *   conn:<agentId>:res:<resourceId> one standalone resource
 */
export type ConnectionState = "active" | "partly_unavailable" | "unavailable" | "busy";

export interface ConnectionMember {
  readonly grantId: string;
  readonly resourceId: string;
  readonly resourceType: string;
  readonly resourceName: string;
  readonly resourceStatus: string;
  readonly capabilities: readonly string[];
  readonly restrictions: GrantRestrictions;
}

export type ConnectionTarget = { readonly kind: "environment"; readonly environmentId: string } | { readonly kind: "resource"; readonly resourceId: string };

export interface Connection {
  readonly key: string;
  readonly agentId: string;
  readonly target: ConnectionTarget;
  /** The agent block key and the target block key (machine block, or the standalone resource block) — the edge's two ends. */
  readonly sourceKey: string;
  readonly targetKey: string;
  /** Handle on the target: `machine` for the whole machine, `res:<id>` for a standalone resource. */
  readonly members: readonly ConnectionMember[];
  readonly label: string;
  readonly state: ConnectionState;
  readonly asksApproval: boolean;
  readonly a11yLabel: string;
}

export const connectionKeyForMachine = (agentId: string, envId: string): string => `conn:${agentId}:env:${envId}`;
export const connectionKeyForResource = (agentId: string, resourceId: string): string => `conn:${agentId}:res:${resourceId}`;

const SECTION_LABEL: Record<string, string> = { desktop: "Screen", browser: "Browser", terminal: "Terminal", filesystem: "Files", host_fs: "Computer files", host_terminal: "Computer terminal", mcp: "Integration" };
const VERB: Record<string, string> = {
  "desktop.view": "see",
  "desktop.input": "use",
  "browser.navigate": "browse",
  "browser.read": "read",
  "browser.interact": "interact",
  "browser.download": "download",
  "terminal.exec": "run",
  "fs.read": "read",
  "fs.write": "write",
  "fs.delete": "delete",
  "host_fs.read": "read",
  "host_fs.write": "write",
  "host_fs.delete": "delete",
  "host_terminal.exec": "run",
  "mcp.invoke": "call",
};
export const sectionLabel = (type: string): string => SECTION_LABEL[type] ?? type;
export const verbOf = (key: string): string => VERB[key] ?? key;

const MAX_LABEL = 44;

/** "Screen: see, use · Browser: read"; sections that do not fit are summarised as "+n". Standalone resource: just the verbs. */
export function connectionLabel(members: readonly ConnectionMember[], withSections: boolean): string {
  if (!withSections) return [...new Set(members.flatMap((m) => m.capabilities.map(verbOf)))].join(", ");
  const sections = members.map((m) => `${sectionLabel(m.resourceType)}: ${m.capabilities.map(verbOf).join(", ")}`);
  let out = "";
  let shown = 0;
  for (const s of sections) {
    const next = out ? `${out} · ${s}` : s;
    if (shown > 0 && next.length > MAX_LABEL) break;
    out = next;
    shown++;
  }
  return shown < sections.length ? `${out} +${String(sections.length - shown)}` : out;
}

const POLICY_DEFAULT = new Map<string, boolean>((CAPABILITY_CATALOG as readonly CapabilityDefinition[]).map((c) => [c.key, c.defaultRequiresApproval]));

/** Resource-specific policy beats a type-wide one, which beats the catalog default (same order the server applies). */
export function requiresApproval(policies: readonly ApprovalPolicy[], resourceId: string, resourceType: string, capabilityKey: string): boolean {
  const own = policies.find((p) => p.resourceId === resourceId && p.capabilityKey === capabilityKey);
  if (own) return own.requiresApproval;
  const typed = policies.find((p) => p.resourceId === null && p.resourceType === resourceType && p.capabilityKey === capabilityKey);
  if (typed) return typed.requiresApproval;
  return POLICY_DEFAULT.get(capabilityKey) ?? false;
}

export interface DeriveConnectionsInput {
  readonly grants: readonly Grant[];
  readonly blocks: readonly Block[];
  readonly policies?: readonly ApprovalPolicy[];
  /** Resources some live execution of the granted agent is using right now. */
  readonly busy?: ReadonlySet<string>;
  /** `${agentId}:${resourceId}` pairs in use now. When given it decides busy per agent (a shared resource is not busy for everyone). */
  readonly busyPairs?: ReadonlySet<string>;
  /** Agent display names by id, for the sentence. */
  readonly agentNames?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
}

const nameOf = (m: ReadonlyMap<string, string> | Readonly<Record<string, string>> | undefined, id: string): string | undefined => (m instanceof Map ? (m as ReadonlyMap<string, string>).get(id) : (m as Readonly<Record<string, string>> | undefined)?.[id]);

export function deriveConnections(input: DeriveConnectionsInput): Connection[] {
  const portOwner = new Map<string, EnvironmentBlock>();
  const portInfo = new Map<string, { type: string; name: string; status: string }>();
  const standalone = new Map<string, Block>();
  for (const b of input.blocks) {
    if (b.kind === "environment") for (const p of b.ports) {
      portOwner.set(p.resourceId, b);
      portInfo.set(p.resourceId, { type: p.type, name: p.name, status: p.status });
    }
    else if (b.kind === "resource") {
      standalone.set(b.id, b);
      portInfo.set(b.id, { type: b.type, name: b.name, status: b.status });
    }
  }
  const groups = new Map<string, { agentId: string; env?: EnvironmentBlock; resourceId?: string; members: ConnectionMember[] }>();
  for (const g of input.grants) {
    if (g.targetKind !== "resource" || g.revokedAt !== null || g.resourceId === null) continue; // tool grants are not drawn yet
    const info = portInfo.get(g.resourceId);
    if (!info) continue; // the resource is gone (or not loaded yet): nothing to draw
    const member: ConnectionMember = { grantId: g.id, resourceId: g.resourceId, resourceType: info.type, resourceName: info.name, resourceStatus: info.status, capabilities: g.capabilities, restrictions: g.restrictions };
    const env = portOwner.get(g.resourceId);
    const key = env ? connectionKeyForMachine(g.agentId, env.id) : connectionKeyForResource(g.agentId, g.resourceId);
    const entry = groups.get(key) ?? { agentId: g.agentId, ...(env ? { env } : { resourceId: g.resourceId }), members: [] };
    entry.members.push(member);
    groups.set(key, entry);
  }

  const policies = input.policies ?? [];
  const out: Connection[] = [];
  for (const [key, g] of groups) {
    const available = g.members.filter((m) => m.resourceStatus === "available").length;
    const busy = g.members.some((m) => m.resourceStatus === "available" && (input.busyPairs ? input.busyPairs.has(`${g.agentId}:${m.resourceId}`) : (input.busy?.has(m.resourceId) ?? false)));
    const state: ConnectionState = available === 0 ? "unavailable" : available < g.members.length ? "partly_unavailable" : busy ? "busy" : "active";
    const asksApproval = g.members.some((m) => m.capabilities.some((c) => requiresApproval(policies, m.resourceId, m.resourceType, c)));
    const agent = nameOf(input.agentNames, g.agentId) ?? "The agent";
    const target = g.env ? ({ kind: "environment", environmentId: g.env.id } as const) : ({ kind: "resource", resourceId: g.resourceId ?? "" } as const);
    const targetName = g.env ? g.env.name : (g.members[0]?.resourceName ?? "");
    const detail = g.members.map((m) => `${sectionLabel(m.resourceType).toLowerCase()} (${m.capabilities.map(verbOf).join(", ")})`).join(", ");
    out.push({
      key,
      agentId: g.agentId,
      target,
      sourceKey: `agent:${g.agentId}`,
      targetKey: g.env ? g.env.key : `res:${g.resourceId ?? ""}`,
      members: g.members,
      label: connectionLabel(g.members, g.env !== undefined),
      state,
      asksApproval,
      a11yLabel: `${agent} can use ${targetName}: ${detail}${asksApproval ? ", some actions ask for approval" : ""}`,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}
