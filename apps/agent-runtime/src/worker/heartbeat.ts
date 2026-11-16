import type { ExecutionGateway } from "../gateway-client/client.js";

/** Periodically renews the lease and turns authoritative controls into the same abort signal as Redis. */
export function startHeartbeat(gateway: ExecutionGateway, intervalMs: number, signal: AbortSignal, onControl: (control: { cancel: boolean; pause: boolean }) => void): () => void {
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (stopped || signal.aborted) return;
    try { onControl((await gateway.heartbeat(signal)).controls); } catch { /* the StepLoop will surface the next authoritative call failure */ }
  };
  const timer = setInterval(() => { void tick(); }, intervalMs);
  return () => { stopped = true; clearInterval(timer); };
}
