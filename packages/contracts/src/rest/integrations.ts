import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

/**
 * MCP integrations (US9, FR-057..FR-059). An integration is a remote MCP server the user registered; its tools are
 * discovered and stored NOT GRANTED, each one can be enabled/disabled and granted to individual agents, and everything the
 * server returns is untrusted data.
 */
export const INTEGRATION_KINDS = ["mcp_streamable_http"] as const;
export const IntegrationKindSchema = z.enum(INTEGRATION_KINDS);
export const INTEGRATION_STATUSES = ["connected", "disconnected", "unauthorized", "error"] as const;
export const IntegrationStatusSchema = z.enum(INTEGRATION_STATUSES);
export type IntegrationStatus = z.infer<typeof IntegrationStatusSchema>;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** `https`, or plain `http` on the loopback interface only (a remote server must be encrypted). */
export const isAllowedIntegrationUrl = (raw: string): boolean => {
  try {
    const u = new URL(raw);
    if (u.username !== "" || u.password !== "") return false;
    return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
  } catch {
    return false;
  }
};

export const IntegrationNameSchema = z.string().trim().min(1).max(80);

export const IntegrationCreateSchema = z
  .object({
    name: IntegrationNameSchema,
    kind: IntegrationKindSchema,
    url: z.string().trim().min(1).max(2048).refine(isAllowedIntegrationUrl, "use an https:// address (http:// only for this computer), without a user name or password in it"),
    /** Bearer token sent to the server. Stored encrypted; never returned. */
    authSecret: z.string().min(1).max(4096).optional(),
  })
  .strict();
export type IntegrationCreate = z.infer<typeof IntegrationCreateSchema>;

export const IntegrationSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  kind: IntegrationKindSchema,
  url: z.string(),
  status: IntegrationStatusSchema,
  /** Why it is not connected (redacted, short); null when connected. */
  statusReason: z.string().nullable(),
  hasAuth: z.boolean(),
  toolCount: z.number().int().nonnegative(),
  /** The `mcp_server` resource that mirrors this integration's status. */
  resourceId: z.uuid().nullable(),
  lastCheckedAt: IsoDateTimeSchema.nullable(),
  /** Spec 004 (FR-024): the owner's note on the integration, stored on its `mcp_server` resource. */
  usageNote: z.string().nullable().optional(),
  createdAt: IsoDateTimeSchema,
});
export type Integration = z.infer<typeof IntegrationSchema>;

export const IntegrationToolSchema = z.object({
  id: z.uuid(),
  /** `mcp.<integrationId>.<name>` */
  key: z.string(),
  /** The tool's own name on the server. */
  name: z.string(),
  /** Shown to the model as the tool description; supplied by the server, so it never grants anything. */
  description: z.string(),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()).nullable(),
  enabled: z.boolean(),
  /** A policy of its own asks the user before this tool runs (`mcp.invoke`, per tool). */
  requiresApproval: z.boolean(),
  grantedAgents: z.array(z.object({ id: z.uuid(), name: z.string(), grantId: z.uuid() })),
});
export type IntegrationTool = z.infer<typeof IntegrationToolSchema>;

/** Spec 004 (FR-025/026): what the server says about itself, sanitized; untrusted data that grants nothing. */
export const SelfDescriptionSchema = z.object({
  serverInstructions: z.string().nullable(),
  derivedLine: z.string().nullable(),
  useServerDescription: z.boolean(),
  describedAt: IsoDateTimeSchema.nullable(),
});
export type SelfDescription = z.infer<typeof SelfDescriptionSchema>;

export const IntegrationDetailSchema = IntegrationSchema.extend({
  tools: z.array(IntegrationToolSchema),
  selfDescription: SelfDescriptionSchema.optional(),
});
export type IntegrationDetail = z.infer<typeof IntegrationDetailSchema>;

export const IntegrationPatchSchema = z.object({ useServerDescription: z.boolean().optional(), usageNote: z.string().max(2000).nullable().optional() }).strict();
export type IntegrationPatch = z.infer<typeof IntegrationPatchSchema>;

export const IntegrationToolPatchSchema = z.object({ enabled: z.boolean() }).strict();
export type IntegrationToolPatch = z.infer<typeof IntegrationToolPatchSchema>;

export const IntegrationRevokeResultSchema = z.object({ agentsLosingAccess: z.array(z.object({ id: z.uuid(), name: z.string() })) });
export type IntegrationRevokeResult = z.infer<typeof IntegrationRevokeResultSchema>;

/** MCP tool keys are `mcp.<integrationId>.<name>`; the name is whatever the server calls the tool (it may contain dots). */
export const MCP_TOOL_KEY_PREFIX = "mcp.";
export const mcpToolKey = (integrationId: string, name: string): string => `${MCP_TOOL_KEY_PREFIX}${integrationId}.${name}`;
export function parseMcpToolKey(key: string): { integrationId: string; name: string } | undefined {
  const m = /^mcp\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(.+)$/i.exec(key);
  return m?.[1] !== undefined && m[2] !== undefined ? { integrationId: m[1].toLowerCase(), name: m[2] } : undefined;
}
