import { z } from "zod";
import { ResourceTypeSchema } from "../catalog/capabilities.js";
import { IsoDateTimeSchema } from "./common.js";

export const RESOURCE_ORIGINS = ["environment", "host", "integration", "manual"] as const;
export const ResourceOriginSchema = z.enum(RESOURCE_ORIGINS);
export const RESOURCE_STATUSES = ["available", "unavailable", "disconnected", "unauthorized"] as const;
export const ResourceStatusSchema = z.enum(RESOURCE_STATUSES);
export type ResourceStatus = z.infer<typeof ResourceStatusSchema>;

export const ResourceSummarySchema = z.object({
  id: z.uuid(),
  type: ResourceTypeSchema,
  originKind: ResourceOriginSchema,
  originId: z.uuid().nullable(),
  name: z.string(),
  status: ResourceStatusSchema,
  exclusive: z.boolean(),
  capabilities: z.array(z.string()),
  agentCount: z.number().int().nonnegative(),
  /** Spec 004 (FR-024): the owner's "when to use" note, ≤ 200 chars (a longer one is `NOTE_TOO_LONG`). */
  usageNote: z.string().nullable().optional(),
  createdAt: IsoDateTimeSchema,
});
export type ResourceSummary = z.infer<typeof ResourceSummarySchema>;

export const ResourceDetailSchema = ResourceSummarySchema.extend({
  config: z.record(z.string(), z.unknown()),
  agents: z.array(z.object({ grantId: z.uuid(), agent: z.object({ id: z.uuid(), name: z.string() }), capabilities: z.array(z.string()), restrictions: z.record(z.string(), z.unknown()).nullable() })),
  heldByUser: z.boolean(),
});
export type ResourceDetail = z.infer<typeof ResourceDetailSchema>;

export const ResourceListQuerySchema = z.object({ type: ResourceTypeSchema.optional(), originKind: ResourceOriginSchema.optional(), status: ResourceStatusSchema.optional() });
export const ControlLeaseSchema = z.object({ leaseId: z.uuid() });
export type ControlLease = z.infer<typeof ControlLeaseSchema>;

// ---- manual resources (US5, FR-030) ------------------------------------------------------------------------------

/**
 * Resource types a user may register by hand: extra terminal / filesystem access to one of their environments
 * (`config.environmentId`). Desktop and browser are exclusive and come only with the environment; host and MCP
 * resources have their own flows (M3).
 */
export const MANUAL_RESOURCE_TYPES = ["terminal", "filesystem"] as const;
export const ManualResourceTypeSchema = z.enum(MANUAL_RESOURCE_TYPES);
export type ManualResourceType = z.infer<typeof ManualResourceTypeSchema>;

export const ResourceNameSchema = z.string().trim().min(1).max(80);
/** Free-form but bounded config (validated per type by the control plane). */
export const ResourceConfigSchema = z.record(z.string().max(64), z.union([z.string().max(2048), z.number(), z.boolean(), z.array(z.string().max(2048)).max(100)])).refine((c) => Object.keys(c).length <= 20, "too many config keys");

export const ManualResourceCreateSchema = z
  .object({ type: ManualResourceTypeSchema, name: ResourceNameSchema, capabilities: z.array(z.string().min(1).max(64)).max(20).optional(), config: ResourceConfigSchema.optional() })
  .strict();
export type ManualResourceCreate = z.infer<typeof ManualResourceCreateSchema>;

export const USAGE_NOTE_MAX = 200;
/** Spec 004: the note is checked by the service (`422 NOTE_TOO_LONG {max: 200}`), so a long one is not a generic validation error. */
export const UsageNoteSchema = z.string().max(2000).nullable();

export const ResourcePatchSchema = z.object({ name: ResourceNameSchema.optional(), config: ResourceConfigSchema.optional(), usageNote: UsageNoteSchema.optional() }).strict();
export type ResourcePatch = z.infer<typeof ResourcePatchSchema>;

export const ManualResourceDeleteResultSchema = z.object({ agentsLosingAccess: z.array(z.object({ id: z.uuid(), name: z.string() })) });
export type ManualResourceDeleteResult = z.infer<typeof ManualResourceDeleteResultSchema>;
