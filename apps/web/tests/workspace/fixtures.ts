import type { AgentSummary, EnvironmentDetail, EnvironmentSummary, EnvironmentTemplate, ResourceSummary } from "@nexus/contracts";

const id = (n: number): string => `0192f0a2-7d6e-7c3a-8b1e-${n.toString(16).padStart(12, "0")}`;
export const ids = { agent: (n: number) => id(0x100 + n), env: (n: number) => id(0x200 + n), res: (n: number) => id(0x300 + n), tpl: id(0x400) };
const now = "2026-11-17T12:00:00.000Z";

export const template: EnvironmentTemplate = {
  id: ids.tpl,
  key: "linux-desktop",
  name: "Linux desktop",
  imageStatus: "ready",
  imageError: null,
  manifest: {
    key: "linux-desktop",
    version: "1.0.0",
    image: { ref: "x:1", digest: "", base: "ghcr.io/linuxserver/baseimage-selkies:debiantrixie@sha256:8ec2ec5f81bc444643838fe3eea79f0e2ba09f6afff4b6f5b39f3e7cc05efcd1" },
    params: { cpuCores: { min: 1, max: 8, default: 2 }, memoryMb: { min: 2048, max: 16384, default: 4096 }, resolution: { allowed: [{ width: 1280, height: 720 }], default: { width: 1280, height: 720 } } },
    exposes: [],
  },
};

export const agent = (n: number, over: Partial<AgentSummary> = {}): AgentSummary => ({ id: ids.agent(n), name: `Agent ${String(n)}`, description: "", enabled: true, status: "enabled", statusReasons: [], modelId: "model-a", memoryMode: "none", updatedAt: now, providerLabel: "Local", ...over });

export const environment = (n: number, over: Partial<EnvironmentSummary> = {}): EnvironmentSummary => ({
  id: ids.env(n), name: `Machine ${String(n)}`, templateId: ids.tpl, templateKey: "linux-desktop", status: "running", statusReason: null,
  cpuCores: 2, memoryMb: 4096, resolution: { width: 1280, height: 720 }, paramsPending: false, createdAt: now, updatedAt: now, resourceCount: 0, ...over,
});

export const envDetail = (n: number, over: Partial<EnvironmentDetail> = {}): EnvironmentDetail => ({ ...environment(n), resources: [], utilization: null, activeExecutions: [], agentsWithAccess: [], ...over });

export const resource = (n: number, over: Partial<ResourceSummary> = {}): ResourceSummary => ({
  id: ids.res(n), type: "desktop", originKind: "environment", originId: null, name: `Resource ${String(n)}`, status: "available", exclusive: true, capabilities: [], agentCount: 0, createdAt: now, ...over,
});

import type { Grant } from "@nexus/contracts";
export const grant = (n: number, agentN: number, resourceN: number, capabilities: string[], over: Partial<Grant> = {}): Grant => ({
  id: `0192f0a2-7d6e-7c3a-8b1e-${(0x500 + n).toString(16).padStart(12, "0")}`, agentId: ids.agent(agentN), targetKind: "resource", resourceId: ids.res(resourceN), toolId: null, capabilities, restrictions: {}, grantedAt: "2026-11-17T12:00:00.000Z", revokedAt: null, ...over,
});
