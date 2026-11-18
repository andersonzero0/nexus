import { z } from "zod";
import { HostCommandSchema, HostFolderConfigSchema, HostTerminalConfigSchema } from "../internal/host-bridge.js";
import { ResourceNameSchema, ResourceStatusSchema } from "./resources.js";
import { IsoDateTimeSchema } from "./common.js";

/**
 * Host access (US8, FR-031..FR-033): nothing on the user's machine is a resource until the user enables it here. Every
 * host resource is scoped (one folder, or an allowlist of commands and working directories) and revocable at any time.
 */
export const HostBridgeStatusSchema = z.enum(["up", "down", "disabled"]);
export type HostBridgeStatus = z.infer<typeof HostBridgeStatusSchema>;

export const HostFolderCreateSchema = z.object({ name: ResourceNameSchema, path: z.string().min(1).max(4096), mode: z.enum(["ro", "rw"]) }).strict();
export type HostFolderCreate = z.infer<typeof HostFolderCreateSchema>;

export const HostTerminalCreateSchema = z
  .object({
    name: ResourceNameSchema,
    allowedCommands: z.array(HostCommandSchema).min(1).max(50),
    allowedCwds: z.array(z.string().min(1).max(4096)).min(1).max(20),
    timeoutS: HostTerminalConfigSchema.shape.timeoutS,
  })
  .strict();
export type HostTerminalCreate = z.infer<typeof HostTerminalCreateSchema>;

const HostResourceBase = {
  id: z.uuid(),
  name: z.string(),
  status: ResourceStatusSchema,
  capabilities: z.array(z.string()),
  agentCount: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
};
export const HostResourceSchema = z.discriminatedUnion("type", [
  z.object({ ...HostResourceBase, type: z.literal("host_filesystem"), config: HostFolderConfigSchema }),
  z.object({ ...HostResourceBase, type: z.literal("host_terminal"), config: HostTerminalConfigSchema }),
]);
export type HostResource = z.infer<typeof HostResourceSchema>;

export const HostOverviewSchema = z.object({ bridgeStatus: HostBridgeStatusSchema, capabilities: z.array(HostResourceSchema) });
export type HostOverview = z.infer<typeof HostOverviewSchema>;

export const HostRevokeResultSchema = z.object({ agentsLosingAccess: z.array(z.object({ id: z.uuid(), name: z.string() })) });
export type HostRevokeResult = z.infer<typeof HostRevokeResultSchema>;
