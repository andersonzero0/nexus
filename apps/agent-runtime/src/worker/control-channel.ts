import { EXECUTION_CONTROL_CHANNEL, ControlMessageSchema } from "@nexus/contracts";
import { Redis } from "ioredis";

export interface ExecutionControl {
  readonly signal: AbortSignal;
  readonly pauseRequested: () => boolean;
  close(): void;
}

/** Redis best-effort fast path. The StepLoop's heartbeat remains authoritative. */
export async function subscribeExecutionControl(redisUrl: string, executionId: string): Promise<ExecutionControl> {
  const subscriber = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const controller = new AbortController();
  let paused = false;
  const onMessage = (channel: string, raw: string): void => {
    if (channel !== EXECUTION_CONTROL_CHANNEL) return;
    const message = ControlMessageSchema.safeParse(JSON.parse(raw) as unknown);
    if (!message.success || message.data.executionId !== executionId) return;
    if (message.data.signal === "cancel") controller.abort();
    else paused = true;
  };
  subscriber.on("message", onMessage);
  await subscriber.subscribe(EXECUTION_CONTROL_CHANNEL);
  return { signal: controller.signal, pauseRequested: () => paused, close: () => { subscriber.off("message", onMessage); subscriber.disconnect(); } };
}
