import { z } from "zod";
import { IsoDateTimeSchema, PaginationQuerySchema } from "./common.js";

export const AUDIT_ACTOR_KINDS = ["user", "agent", "platform"] as const;
export const AUDIT_OUTCOMES = ["success", "denied", "failed"] as const;

/** `GET /audit-records` item (FR-056). Details are redacted before they are stored. */
export const AuditRecordSchema = z.object({
  id: z.uuid(),
  at: IsoDateTimeSchema,
  actorKind: z.enum(AUDIT_ACTOR_KINDS),
  actorId: z.uuid().nullable(),
  action: z.string(),
  targetKind: z.string(),
  targetId: z.uuid().nullable(),
  executionId: z.uuid().nullable(),
  outcome: z.enum(AUDIT_OUTCOMES),
  details: z.record(z.string(), z.unknown()),
});
export type AuditRecord = z.infer<typeof AuditRecordSchema>;

/** `action` matches exactly, or as a prefix when it ends with `*` (e.g. `operation.*`). */
export const AuditQuerySchema = PaginationQuerySchema.extend({
  action: z.string().min(1).max(100).optional(),
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
});
export type AuditQuery = z.infer<typeof AuditQuerySchema>;
