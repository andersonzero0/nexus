import { z } from "zod";

/** Dispatch queue job (runtime-gateway §1). Carries NO secrets and NO task text. */
export const ExecutionJobSchema = z.object({
  kind: z.enum(["start", "continue"]),
  executionId: z.uuid(),
  enqueuedAt: z.iso.datetime({ offset: true }),
});
export type ExecutionJob = z.infer<typeof ExecutionJobSchema>;

export const EXECUTIONS_QUEUE_NAME = "executions";
/** Redis pub/sub channel for best-effort fast control signals (runtime-gateway §2). */
export const EXECUTION_CONTROL_CHANNEL = "nexus:execution-control";

export const ControlMessageSchema = z.object({
  executionId: z.uuid(),
  signal: z.enum(["cancel", "pause"]),
});
export type ControlMessage = z.infer<typeof ControlMessageSchema>;

export const executionJobId = (executionId: string, kind: "start" | "continue", transcriptVersion: number): string =>
  // BullMQ rejects ':' only in custom ids that look like repeat keys; '_' keeps the contract's three parts readable.
  `${executionId}_${kind}_${String(transcriptVersion)}`;

/** Locations (relative to `$NEXUS_DATA`) shared by the control plane and the agent runtime. */
export const INTERNAL_SOCKET_RELATIVE = "run/control-plane-internal.sock";
export const RUNTIME_TOKEN_RELATIVE = "secrets/runtime-service.token";
export const INTERNAL_API_BASE = "/internal/v1";
