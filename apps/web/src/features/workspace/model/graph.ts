import type { AgentSummary, EnvironmentDetail, EnvironmentSummary, EnvironmentTemplate, ResourceSummary } from "@nexus/contracts";
import { describeBlock, describePort } from "./describe";
import type { BlockKey } from "./arrangement-schema";
import type { Block, ResourcePort } from "./types";

export type { AgentBlock, Block, BlockKind, EnvironmentBlock, ResourceBlock, ResourcePort } from "./types";

/**
 * Pure mirror of the control plane's `followsEnvironment` rule (the web must not import control-plane code): a resource belongs to
 * environment E when it was exposed by E, or a manual resource was bound to E (`originId = E`).
 */
export const belongsToEnvironment = (r: Pick<ResourceSummary, "originKind" | "originId">, environmentId: string): boolean =>
  (r.originKind === "environment" || r.originKind === "manual") && r.originId === environmentId;

export const agentKey = (id: string): BlockKey => `agent:${id}`;
export const environmentKey = (id: string): BlockKey => `env:${id}`;
export const resourceKey = (id: string): BlockKey => `res:${id}`;

/** Base-image tag of a template, e.g. `ghcr.io/x/baseimage-selkies:debiantrixie@sha256:…` ⇒ `debiantrixie`. */
export function imageTag(base: string): string {
  const withoutDigest = base.split("@")[0] ?? base;
  const last = withoutDigest.split("/").pop() ?? withoutDigest;
  const idx = last.indexOf(":");
  return idx >= 0 ? last.slice(idx + 1) : last;
}

export interface DeriveInput {
  readonly agents: readonly AgentSummary[];
  /** `modelSettings.effort` per agent id (from agent details). */
  readonly efforts: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  readonly environments: readonly EnvironmentSummary[];
  readonly environmentDetails: ReadonlyMap<string, EnvironmentDetail> | Readonly<Record<string, EnvironmentDetail>>;
  readonly templates: readonly EnvironmentTemplate[];
  readonly resources: readonly ResourceSummary[];
}

const lookup = <T>(m: ReadonlyMap<string, T> | Readonly<Record<string, T>>, id: string): T | undefined => (m instanceof Map ? (m as ReadonlyMap<string, T>).get(id) : (m as Readonly<Record<string, T>>)[id]);

export function derivePort(r: ResourceSummary, live: Partial<Pick<ResourcePort, "inUse" | "heldByUser" | "pendingApprovals">> = {}): ResourcePort {
  const base = { resourceId: r.id, type: r.type, name: r.name, status: r.status, exclusive: r.exclusive, inUse: live.inUse ?? false, heldByUser: live.heldByUser ?? false, pendingApprovals: live.pendingApprovals ?? 0 };
  return { ...base, a11yLabel: describePort(base) };
}

export function deriveBlocks(input: DeriveInput): Block[] {
  const blocks: Block[] = [];

  for (const a of input.agents) {
    const base = { key: agentKey(a.id), id: a.id, name: a.name, kind: "agent" as const, status: a.status, statusReasons: a.statusReasons, model: a.modelId, effort: lookup(input.efforts, a.id) ?? null, providerLabel: a.providerLabel };
    blocks.push({ ...base, a11yLabel: describeBlock({ ...base, a11yLabel: "" }) });
  }

  const owned = new Set<string>();
  for (const e of input.environments) {
    const ports = input.resources.filter((r) => belongsToEnvironment(r, e.id)).map((r) => derivePort(r));
    for (const p of ports) owned.add(p.resourceId);
    const detail = lookup(input.environmentDetails, e.id);
    const template = input.templates.find((t) => t.id === e.templateId);
    const os = template ? `${template.name} (${imageTag(template.manifest.image.base)})` : e.templateKey;
    const util = detail?.utilization ?? null;
    const base = {
      key: environmentKey(e.id),
      id: e.id,
      name: e.name,
      kind: "environment" as const,
      status: e.status,
      statusReason: e.statusReason,
      os,
      cpuCores: e.cpuCores,
      memoryMb: e.memoryMb,
      cpuPercent: util ? Math.round(util.cpuPercent * 10) / 10 : null,
      memoryUsedMb: util ? Math.round(util.memoryBytes / 1_048_576) : null,
      ports,
      usedBy: detail?.activeExecutions.map((x) => x.agentName) ?? [],
      agentsWithAccess: detail?.agentsWithAccess.map((a) => a.name) ?? [],
    };
    blocks.push({ ...base, a11yLabel: describeBlock({ ...base, a11yLabel: "" }) });
  }

  for (const r of input.resources) {
    if (owned.has(r.id)) continue;
    const base = { key: resourceKey(r.id), id: r.id, name: r.name, kind: "resource" as const, type: r.type, status: r.status, originKind: r.originKind, exclusive: r.exclusive };
    blocks.push({ ...base, a11yLabel: describeBlock({ ...base, a11yLabel: "" }) });
  }
  return blocks;
}
