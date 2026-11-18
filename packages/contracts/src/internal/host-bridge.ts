import { z } from "zod";
import { FS_MAX_LIST_ENTRIES, FS_MAX_READ_BYTES, FS_MAX_WRITE_BYTES, FsListEntrySchema, TERMINAL_MAX_OUTPUT_BYTES, TERMINAL_MAX_TIMEOUT_S } from "../environments/env-agent.js";

/**
 * Host bridge API (contracts/resource-adapters.md "Host Bridge API", research R16). HTTP over a Unix socket
 * (`$NEXUS_DATA/run/host-bridge.sock`, mode 0600) with a bearer token only the control plane reads.
 *
 * The bridge holds NO authority of its own: the control plane pushes the set of enabled capabilities with
 * `PUT /capabilities` (at start-up sync and on every change) and the bridge re-validates every call against it.
 * With an empty set the bridge exposes nothing (FR-031).
 */
export const HOST_BRIDGE_SOCKET_RELATIVE = "run/host-bridge.sock";
export const HOST_BRIDGE_TOKEN_RELATIVE = "secrets/host-bridge.token";
export const HOST_BRIDGE_API_BASE = "/v1";

export const HOST_BRIDGE_ERROR_CODES = [
  "HOST_PATH_OUTSIDE_ROOT",
  "HOST_SYMLINK_ESCAPE",
  "HOST_COMMAND_NOT_ALLOWED",
  "HOST_CWD_NOT_ALLOWED",
  "HOST_CAPABILITY_DISABLED",
  "HOST_TIMEOUT",
  /** Not security rejections: ordinary failures of a permitted operation. */
  "HOST_READ_ONLY",
  "HOST_INVALID_PATH",
  "HOST_NOT_FOUND",
  "HOST_ALREADY_EXISTS",
  "HOST_NOT_A_FILE",
  "HOST_NOT_A_DIRECTORY",
  "HOST_NOT_EMPTY",
  "HOST_TOO_LARGE",
  "HOST_IO_ERROR",
  "HOST_COMMAND_FAILED_TO_START",
  "VALIDATION_FAILED",
  "UNAUTHORIZED",
  "NOT_FOUND",
  "INTERNAL",
] as const;
export const HostBridgeErrorCodeSchema = z.enum(HOST_BRIDGE_ERROR_CODES);
export type HostBridgeErrorCode = z.infer<typeof HostBridgeErrorCodeSchema>;

/** Rejections that are security decisions: the control plane audits every one of them (SC-006, FR-038). */
export const HOST_SECURITY_REJECTIONS = ["HOST_PATH_OUTSIDE_ROOT", "HOST_SYMLINK_ESCAPE", "HOST_COMMAND_NOT_ALLOWED", "HOST_CWD_NOT_ALLOWED", "HOST_CAPABILITY_DISABLED", "HOST_READ_ONLY"] as const;
export const isHostSecurityRejection = (code: string): boolean => (HOST_SECURITY_REJECTIONS as readonly string[]).includes(code);

export const HostBridgeErrorBodySchema = z.object({ error: z.object({ code: HostBridgeErrorCodeSchema, message: z.string() }) });
export type HostBridgeErrorBody = z.infer<typeof HostBridgeErrorBodySchema>;

// ---- capability set (control plane → bridge) -------------------------------------------------------------------

const AbsolutePath = z.string().min(1).max(4096).refine((p) => p.startsWith("/") && !p.includes("\0"), "must be an absolute path without NUL bytes");

export const HostCommandSchema = z.object({ path: AbsolutePath, argsPattern: z.string().max(500).optional() }).strict();
export type HostCommand = z.infer<typeof HostCommandSchema>;

export const HostFolderConfigSchema = z.object({ root: AbsolutePath, mode: z.enum(["ro", "rw"]) }).strict();
export type HostFolderConfig = z.infer<typeof HostFolderConfigSchema>;

export const HostTerminalConfigSchema = z
  .object({
    allowedCommands: z.array(HostCommandSchema).min(1).max(50),
    allowedCwds: z.array(AbsolutePath).min(1).max(20),
    timeoutS: z.number().int().min(1).max(TERMINAL_MAX_TIMEOUT_S),
  })
  .strict();
export type HostTerminalConfig = z.infer<typeof HostTerminalConfigSchema>;

export const BridgeCapabilitySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("host_filesystem"), resourceId: z.uuid(), config: HostFolderConfigSchema }).strict(),
  z.object({ type: z.literal("host_terminal"), resourceId: z.uuid(), config: HostTerminalConfigSchema }).strict(),
]);
export type BridgeCapability = z.infer<typeof BridgeCapabilitySchema>;

export const BridgeCapabilitiesPutSchema = z.object({ capabilities: z.array(BridgeCapabilitySchema).max(200) }).strict();
export type BridgeCapabilitiesPut = z.infer<typeof BridgeCapabilitiesPutSchema>;
export const BridgeCapabilitiesResultSchema = z.object({ revision: z.string(), count: z.number().int().nonnegative() });

export const BridgeHealthSchema = z.object({ ready: z.boolean(), capabilities: z.array(z.string()), revision: z.string() });
export type BridgeHealth = z.infer<typeof BridgeHealthSchema>;

// ---- filesystem ----------------------------------------------------------------------------------------------

/** A path relative to the folder root. Absolute paths, `..` and NUL bytes are rejected by the bridge. */
export const HostRelativePathSchema = z.string().max(4096);

export const BridgeFsListRequestSchema = z.object({ path: HostRelativePathSchema.default(".") }).strict();
export const BridgeFsListResultSchema = z.object({ entries: z.array(FsListEntrySchema).max(FS_MAX_LIST_ENTRIES), truncated: z.boolean() });
export type BridgeFsListResult = z.infer<typeof BridgeFsListResultSchema>;

export const BridgeFsReadRequestSchema = z.object({ path: HostRelativePathSchema, maxBytes: z.number().int().min(1).max(FS_MAX_READ_BYTES).default(FS_MAX_READ_BYTES) }).strict();
export const BridgeFsReadResultSchema = z.object({ content: z.string(), encoding: z.enum(["utf8", "base64"]), size: z.number().int().nonnegative(), truncated: z.boolean() });
export type BridgeFsReadResult = z.infer<typeof BridgeFsReadResultSchema>;

export const BridgeFsWriteRequestSchema = z
  .object({ path: HostRelativePathSchema, content: z.string().max(FS_MAX_WRITE_BYTES), encoding: z.enum(["utf8", "base64"]).default("utf8"), mode: z.enum(["create", "overwrite"]).default("overwrite") })
  .strict();
export const BridgeFsWriteResultSchema = z.object({ bytesWritten: z.number().int().nonnegative() });
export type BridgeFsWriteResult = z.infer<typeof BridgeFsWriteResultSchema>;

export const BridgeFsDeleteRequestSchema = z.object({ path: HostRelativePathSchema }).strict();

// ---- terminal ------------------------------------------------------------------------------------------------

export const BridgeTerminalExecRequestSchema = z
  .object({
    command: z.string().min(1).max(4096),
    args: z.array(z.string().max(8192)).max(256).default([]),
    cwd: z.string().min(1).max(4096),
    timeoutS: z.number().int().min(1).max(TERMINAL_MAX_TIMEOUT_S).default(30),
  })
  .strict();
export type BridgeTerminalExecRequest = z.input<typeof BridgeTerminalExecRequestSchema>;
export const BridgeTerminalExecResultSchema = z.object({
  exitCode: z.number().int().nullable(),
  signal: z.string().nullable(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  durationMs: z.number().int().nonnegative(),
});
export type BridgeTerminalExecResult = z.infer<typeof BridgeTerminalExecResultSchema>;
export { TERMINAL_MAX_OUTPUT_BYTES as BRIDGE_TERMINAL_MAX_OUTPUT_BYTES };
