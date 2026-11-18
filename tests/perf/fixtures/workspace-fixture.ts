import type { Page, Route } from "@playwright/test";

/**
 * Synthetic platform for the canvas performance suite (SC-007, SC-011). Every REST response is fulfilled through `page.route`, so the test
 * measures the canvas, not a control plane. Two profiles: LARGE (100 blocks, 200 connections) and SMALL (3 agents, 2 machines).
 */
const NOW = "2026-11-17T12:00:00.000Z";
// RFC 4122 variant nibble (8) is required by z.uuid()
const uuid = (kind: number, n: number): string => `0192f0a2-7d6e-7c3a-8${(kind >> 4).toString(16).padStart(3, "0")}-${n.toString(16).padStart(12, "0")}`;
const KIND = { agent: 0x1000, env: 0x2000, res: 0x3000, grant: 0x4000, tpl: 0x5000 } as const;
const TYPES = ["desktop", "browser", "terminal", "filesystem"] as const;
const CAPS: Record<(typeof TYPES)[number], string[]> = { desktop: ["desktop.view"], browser: ["browser.read"], terminal: ["terminal.exec"], filesystem: ["fs.read"] };

export interface Profile {
  readonly name: string;
  readonly agents: number;
  readonly environments: number;
  /** Connections drawn: each agent is connected to this many machines (round robin). */
  readonly machinesPerAgent: number;
}
export const LARGE: Profile = { name: "large", agents: 50, environments: 50, machinesPerAgent: 4 }; // 100 blocks, 200 connections
export const SMALL: Profile = { name: "small", agents: 3, environments: 2, machinesPerAgent: 1 };

export function build(p: Profile) {
  const template = {
    id: uuid(KIND.tpl, 1), key: "linux-desktop", name: "Linux desktop", imageStatus: "ready", imageError: null,
    manifest: { key: "linux-desktop", version: "1.0.0", image: { ref: "x:1", digest: "", base: "ghcr.io/x/baseimage-selkies:debiantrixie@sha256:8ec2ec5f81bc444643838fe3eea79f0e2ba09f6afff4b6f5b39f3e7cc05efcd1" }, params: { cpuCores: { min: 1, max: 8, default: 2 }, memoryMb: { min: 2048, max: 16384, default: 4096 }, resolution: { allowed: [{ width: 1280, height: 720 }], default: { width: 1280, height: 720 } } }, exposes: [] },
  };
  const agents = Array.from({ length: p.agents }, (_, i) => ({ id: uuid(KIND.agent, i + 1), name: `Agent ${String(i + 1)}`, description: "", enabled: true, status: "enabled", statusReasons: [] as string[], modelId: "model-a", memoryMode: "none", updatedAt: NOW, providerLabel: "Local" }));
  const agentDetails = agents.map((a) => ({ ...a, instructions: "", providerCredentialId: null, modelSettings: { effort: "medium", maxOutputTokens: 4096, thinkingDisplay: "omitted", refusalFallback: false }, limits: { maxSteps: 50, maxDurationS: 1800, maxSpendUsd: null }, toolKeys: [] as string[], version: 1, createdAt: NOW }));
  const environments = Array.from({ length: p.environments }, (_, i) => ({ id: uuid(KIND.env, i + 1), name: `Machine ${String(i + 1)}`, templateId: template.id, templateKey: template.key, status: "running", statusReason: null, cpuCores: 2, memoryMb: 4096, resolution: { width: 1280, height: 720 }, paramsPending: false, createdAt: NOW, updatedAt: NOW, resourceCount: TYPES.length }));
  const resources = environments.flatMap((e, ei) => TYPES.map((t, ti) => ({ id: uuid(KIND.res, ei * 10 + ti + 1), type: t, originKind: "environment", originId: e.id, name: `${t} ${String(ei + 1)}`, status: "available", exclusive: t === "desktop" || t === "browser", capabilities: CAPS[t], agentCount: 0, createdAt: NOW })));
  const details = environments.map((e, ei) => ({ ...e, resources: TYPES.map((t, ti) => ({ id: uuid(KIND.res, ei * 10 + ti + 1), type: t, name: `${t} ${String(ei + 1)}`, status: "available" })), utilization: null, activeExecutions: [], agentsWithAccess: [] }));
  let g = 0;
  const grants = agents.flatMap((a, ai) =>
    Array.from({ length: p.machinesPerAgent }, (_, k) => {
      const ei = (ai + k) % p.environments;
      const t = TYPES[k % TYPES.length] ?? "desktop";
      g += 1;
      return { id: uuid(KIND.grant, g), agentId: a.id, targetKind: "resource", resourceId: uuid(KIND.res, ei * 10 + TYPES.indexOf(t) + 1), toolId: null, capabilities: CAPS[t], restrictions: {}, grantedAt: NOW, revokedAt: null };
    }),
  );
  const tools = [{ id: uuid(0x6000, 1), key: "desktop.screenshot", name: "Screenshot", description: "", kind: "resource", resourceType: "desktop", capability: { key: "desktop.view", access: "read", sensitivity: "low" }, enabled: true }];
  return { template, agents, agentDetails, environments, details, resources, grants, tools, blocks: p.agents + p.environments, connections: grants.length };
}
export type Fixture = ReturnType<typeof build>;

const json = (route: Route, body: unknown, status = 200): Promise<void> => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

/** Answers every API call the workspace makes from the fixture; the WebSocket is accepted and silent. */
export async function install(page: Page, f: Fixture): Promise<void> {
  await page.routeWebSocket((url) => url.pathname === "/api/ws", () => undefined);
  // only the API: the dev server also serves source files whose paths contain "/api/" (src/shared/api/client.ts)
  await page.route((url) => url.pathname.startsWith("/api/"), async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api/, "");
    if (route.request().method() !== "GET") return json(route, { ok: true });
    if (path === "/auth/state") return json(route, { setupRequired: false, authenticated: true });
    if (path === "/agents") return json(route, f.agents);
    const agent = /^\/agents\/([^/]+)$/.exec(path);
    if (agent) return json(route, f.agentDetails.find((a) => a.id === agent[1]) ?? {}, 200);
    if (path === "/environments") return json(route, f.environments);
    const env = /^\/environments\/([^/]+)$/.exec(path);
    if (env) return json(route, f.details.find((e) => e.id === env[1]) ?? {});
    if (path === "/environment-templates") return json(route, [f.template]);
    if (path === "/resources") return json(route, f.resources);
    if (path === "/grants") return json(route, f.grants);
    if (path === "/tools") return json(route, f.tools);
    if (path === "/approval-policies") return json(route, []);
    if (path === "/executions") return json(route, { items: [], nextCursor: null });
    if (path === "/approvals") return json(route, []);
    if (path === "/providers") return json(route, []);
    return json(route, {}, 404);
  });
}
