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
