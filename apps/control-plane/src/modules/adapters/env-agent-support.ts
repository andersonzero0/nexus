import { EnvAgentHealthSchema } from "@nexus/contracts";
import type { AdapterContext, ResourceHealth, ResourceRecord } from "./adapter.js";
import { callEnvAgent } from "./env-agent.http.js";

/** Where an environment resource's env-agent is. Throws when the resource is not environment-backed or the env is down. */
export async function agentTarget(ctx: AdapterContext, resource: ResourceRecord): Promise<{ url: string; token: string }> {
  if (!resource.environmentId) throw new Error(`${resource.type} resource has no environment`);
  const [eps, token] = await Promise.all([ctx.environments.endpointsFor(resource.environmentId), ctx.environments.agentToken(resource.environmentId)]);
  return { url: eps.envAgentUrl, token };
}

export async function envAgentHealth(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
  try {
    const t = await agentTarget(ctx, resource);
    const res = await callEnvAgent(t.url, t.token, "GET", "/health", undefined, 5000);
    if (res.status === 401) return { status: "unauthorized", reason: "env-agent rejected the token" };
    const parsed = EnvAgentHealthSchema.safeParse(JSON.parse(res.body.toString("utf8")));
    return parsed.success && parsed.data.ready ? { status: "available" } : { status: "unavailable", reason: "env-agent is not ready" };
  } catch {
    return { status: "disconnected", reason: "env-agent is not reachable" };
  }
}

/** The `{ error: { code, message } }` an env-agent answers with, else a generic message. */
export function agentError(body: Buffer, status: number): { code: string; message: string } {
  try {
    const j = JSON.parse(body.toString("utf8")) as { error?: { code?: unknown; message?: unknown } };
    if (typeof j.error?.message === "string") return { code: typeof j.error.code === "string" ? j.error.code : "ENV_AGENT_ERROR", message: j.error.message.slice(0, 300) };
  } catch {
    // not JSON
  }
  return { code: "ENV_AGENT_ERROR", message: `env-agent answered ${String(status)}` };
}
