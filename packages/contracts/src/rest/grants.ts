import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

export const GRANT_TARGET_KINDS = ["resource", "tool"] as const;
export const GrantTargetKindSchema = z.enum(GRANT_TARGET_KINDS);
export type GrantTargetKind = z.infer<typeof GrantTargetKindSchema>;

/**
 * Optional narrowing of a grant (contracts/resource-adapters.md "Grant restrictions"). Evaluated by
 * `domain/permissions.authorize` on every call and again by the adapter on the actual traffic.
 * `.strict()`: an unknown key is rejected instead of being silently inert.
 */
export const GrantRestrictionsSchema = z
  .object({
    /** Host globs (`example.com`, `*.example.com`, `*`) for `browser.navigate`; empty/absent = any public http(s) host. */
    urlAllow: z.array(z.string().min(1).max(253)).max(100).optional(),
    urlDeny: z.array(z.string().min(1).max(253)).max(100).optional(),
    /** Explicit opt-in to internal hosts (localhost, private ranges). Default false. */
    allowInternal: z.boolean().optional(),
    /** Relative sub-paths within a filesystem/host folder root. */
    paths: z.array(z.string().min(1).max(1024)).max(100).optional(),
    /** Subset of the resource's command allowlist. */
    commands: z
      .array(z.object({ path: z.string().min(1).max(1024), argsPattern: z.string().max(200).optional() }).strict())
      .max(100)
      .optional(),
  })
  .strict();
export type GrantRestrictions = z.infer<typeof GrantRestrictionsSchema>;

export const GrantSchema = z.object({
  id: z.uuid(),
  agentId: z.uuid(),
  targetKind: GrantTargetKindSchema,
  resourceId: z.uuid().nullable(),
  toolId: z.uuid().nullable(),
  capabilities: z.array(z.string()).min(1),
  restrictions: GrantRestrictionsSchema,
  grantedAt: IsoDateTimeSchema,
  revokedAt: IsoDateTimeSchema.nullable(),
});
export type Grant = z.infer<typeof GrantSchema>;

const Capabilities = z.array(z.string().min(1).max(64)).min(1).max(32);

/** `POST /grants`. Only the signed-in user can call this; no agent-reachable route can (FR-037). */
export const GrantCreateSchema = z
  .object({
    agentId: z.uuid(),
    targetKind: GrantTargetKindSchema,
    resourceId: z.uuid().optional(),
    toolId: z.uuid().optional(),
    capabilities: Capabilities,
    restrictions: GrantRestrictionsSchema.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.targetKind === "resource" && (v.resourceId === undefined || v.toolId !== undefined)) ctx.addIssue({ code: "custom", path: ["resourceId"], message: "a resource grant needs resourceId and no toolId" });
    if (v.targetKind === "tool" && (v.toolId === undefined || v.resourceId !== undefined)) ctx.addIssue({ code: "custom", path: ["toolId"], message: "a tool grant needs toolId and no resourceId" });
  });
export type GrantCreate = z.infer<typeof GrantCreateSchema>;

/** `PATCH /grants/:id` — implemented as revoke + new grant; returns the new grant. */
export const GrantPatchSchema = z
  .object({ capabilities: Capabilities.optional(), restrictions: GrantRestrictionsSchema.optional() })
  .strict()
  .refine((v) => v.capabilities !== undefined || v.restrictions !== undefined, { message: "nothing to change" });
export type GrantPatch = z.infer<typeof GrantPatchSchema>;

export const GrantListQuerySchema = z.object({
  agentId: z.uuid().optional(),
  resourceId: z.uuid().optional(),
  toolId: z.uuid().optional(),
  active: z.enum(["true", "false"]).optional(),
});
export type GrantListQuery = z.infer<typeof GrantListQuerySchema>;
