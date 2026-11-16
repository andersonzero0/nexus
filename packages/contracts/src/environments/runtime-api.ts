import { z } from "zod";
import { ResolutionSchema } from "./manifest.js";
import { ImageStatusSchema } from "./rest.js";

/** Control Plane → Environment Runtime (contracts/environment-runtime.md §A). The runtime has NO way to change container invariants. */
/** Locations (relative to `$NEXUS_DATA`) shared by the environment runtime (server) and the control plane (client). */
export const ENV_RUNTIME_SOCKET_RELATIVE = "run/env-runtime.sock";
export const ENV_RUNTIME_TOKEN_RELATIVE = "secrets/env-runtime.token";
export const ENV_RUNTIME_API_BASE = "/v1";

/** Basic-auth user of the Selkies endpoint inside every desktop container (`CUSTOM_USER`). */
export const STREAM_BASIC_AUTH_USER = "nexus";

export const ENV_RUNTIME_PORT_INTERNAL = { envAgent: 7801, stream: 3000 } as const;

export const RuntimeCapacitySchema = z.object({
  cpuCoresTotal: z.number().nonnegative(),
  cpuCoresReserved: z.number().nonnegative(),
  memoryMbTotal: z.number().nonnegative(),
  memoryMbAvailable: z.number().nonnegative(),
  memoryMbReserved: z.number().nonnegative(),
});
export type RuntimeCapacity = z.infer<typeof RuntimeCapacitySchema>;

export const RuntimeImageStatusSchema = z.object({ status: ImageStatusSchema, digest: z.string().optional(), error: z.string().optional() });
export type RuntimeImageStatus = z.infer<typeof RuntimeImageStatusSchema>;

export const RuntimeEnvironmentCreateSchema = z
  .object({
    id: z.uuid(),
    templateKey: z.string(),
    cpuCores: z.number().positive(),
    memoryMb: z.number().int().positive(),
    resolution: ResolutionSchema.optional(),
    secrets: z.object({ envAgentToken: z.string().min(16), streamPassword: z.string().min(12), streamMasterToken: z.string().min(16) }),
  })
  .strict();
export type RuntimeEnvironmentCreate = z.infer<typeof RuntimeEnvironmentCreateSchema>;

export const EnvEndpointsSchema = z.object({ envAgentUrl: z.string(), streamUrl: z.string() });
export type EnvEndpoints = z.infer<typeof EnvEndpointsSchema>;

export const RuntimeCreatedSchema = z.object({ containerId: z.string(), networkId: z.string() });
export type RuntimeCreated = z.infer<typeof RuntimeCreatedSchema>;
export const RuntimeStartedSchema = z.object({ endpoints: EnvEndpointsSchema });
export const RuntimeStopSchema = z.object({ timeoutS: z.number().int().min(1).max(120).default(20) });

export const RUNTIME_CONTAINER_STATES = ["created", "running", "exited", "dead", "missing"] as const;
export const RuntimeStatusSchema = z.object({ state: z.enum(RUNTIME_CONTAINER_STATES), exitCode: z.number().int().optional(), oomKilled: z.boolean().optional() });
export type RuntimeStatus = z.infer<typeof RuntimeStatusSchema>;

export const RuntimeStatsSchema = z.object({ cpuPercent: z.number().nonnegative(), memoryBytes: z.number().nonnegative(), memoryLimitBytes: z.number().nonnegative(), at: z.string() });
export type RuntimeStats = z.infer<typeof RuntimeStatsSchema>;
export const RuntimeLogsSchema = z.object({ lines: z.array(z.string()) });

export const ENV_RUNTIME_EVENT_KINDS = ["died", "oom", "started", "stopped", "health_failed", "image_progress"] as const;
export const EnvRuntimeEventSchema = z.object({ environmentId: z.string().nullable(), kind: z.enum(ENV_RUNTIME_EVENT_KINDS), detail: z.record(z.string(), z.unknown()).optional() });
export type EnvRuntimeEvent = z.infer<typeof EnvRuntimeEventSchema>;

/** Capacity / template failures: the runtime answers these with typed problem bodies. */
export const CapacityInsufficientSchema = z.object({ requested: z.object({ cpuCores: z.number(), memoryMb: z.number() }), available: z.object({ cpuCores: z.number(), memoryMb: z.number() }) });
export type CapacityInsufficient = z.infer<typeof CapacityInsufficientSchema>;
