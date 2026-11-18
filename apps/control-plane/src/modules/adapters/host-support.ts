import { HostBridgeErrorBodySchema } from "@nexus/contracts";
import { fail, type AdapterContext, type HostBridgeRequest, type OperationResult, type ResourceHealth, type ResourceRecord } from "./adapter.js";

/** Calls the bridge; a bridge that cannot be reached is a retryable `RESOURCE_UNAVAILABLE`, never a hang. */
export async function callBridge(ctx: AdapterContext, req: HostBridgeRequest): Promise<{ ok: true; body: unknown } | { ok: false; result: OperationResult }> {
  if (!ctx.hostBridge) return { ok: false, result: fail("RESOURCE_UNAVAILABLE", "The host bridge is not available", true) };
  try {
    const r = await ctx.hostBridge.call(req);
    if (r.status >= 200 && r.status < 300) return { ok: true, body: r.body };
    const e = HostBridgeErrorBodySchema.safeParse(r.body);
    if (!e.success) return { ok: false, result: fail("RESOURCE_UNAVAILABLE", `the host bridge answered ${String(r.status)}`, r.status >= 500) };
    // HOST_* codes are the stable codes of the contract; they are NOT retryable (a rejection stays a rejection)
    return { ok: false, result: fail(e.data.error.code, e.data.error.message.slice(0, 300), false) };
  } catch (e) {
    if (req.signal.aborted) return { ok: false, result: fail("RESOURCE_UNAVAILABLE", "The host operation was cancelled", true) };
    return { ok: false, result: fail("RESOURCE_UNAVAILABLE", e instanceof Error ? e.message : "The host bridge is not reachable", true) };
  }
}

export async function hostHealth(ctx: AdapterContext, resource: ResourceRecord): Promise<ResourceHealth> {
  if (!ctx.hostBridge) return { status: "disconnected", reason: "the host bridge is not available" };
  return (await ctx.hostBridge.holds(resource.id)) ? { status: "available" } : { status: "disconnected", reason: "the host bridge is not reachable or does not hold this capability" };
}
