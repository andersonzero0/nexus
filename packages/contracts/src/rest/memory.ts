import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { MemoryTypeSchema } from "./prompt.js";

/** `agent_memory_items.content` upper bound (data-model). */
export const MAX_MEMORY_CHARS = 4000;

export const MEMORY_STATUSES = ["active", "pending"] as const;
export const MemoryStatusSchema = z.enum(MEMORY_STATUSES);
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>;
export const MEMORY_PENDING_REASONS = ["lesson_review", "verbatim_output"] as const;
export const MEMORY_ORIGIN_KINDS = ["execution", "conversation", "owner", "unknown"] as const;
export const MEMORY_STALE_FILTERS = ["unused", "unconfirmed"] as const;

/** `m12`: how the model (and the owner) names an item. */
export const MEMORY_REF = /^m[1-9]\d{0,8}$/;
export const MemoryRefSchema = z.string().regex(MEMORY_REF, "a memory ref looks like m12");

/** An agent memory item as the owner sees it (rest-api.md "Memory"). `sourceExecutionId` is kept from the first release. */
export const MemoryItemSchema = z.object({
  id: z.uuid(),
  ref: MemoryRefSchema,
  content: z.string().min(1).max(MAX_MEMORY_CHARS),
  type: MemoryTypeSchema,
  status: MemoryStatusSchema,
  pendingReason: z.enum(MEMORY_PENDING_REASONS).nullable(),
  origin: z.object({ kind: z.enum(MEMORY_ORIGIN_KINDS), executionId: z.uuid().nullable(), conversationId: z.uuid().nullable() }),
  sourceExecutionId: z.uuid().nullable(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
  lastChangedBy: z.enum(["agent", "owner"]),
  useCount: z.number().int().nonnegative(),
  lastUsedAt: IsoDateTimeSchema.nullable(),
  lastConfirmedAt: IsoDateTimeSchema,
  /** unused ≥ 60 days (or never used and created ≥ 60 days ago); a fact not confirmed for ≥ 90 days. */
  stale: z.object({ unused: z.boolean(), unconfirmed: z.boolean() }),
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const MemoryListQuerySchema = z.object({
  status: MemoryStatusSchema.optional(),
  type: MemoryTypeSchema.optional(),
  stale: z.enum(MEMORY_STALE_FILTERS).optional(),
});
export type MemoryListQuery = z.infer<typeof MemoryListQuerySchema>;

export const MemorySummarySchema = z.object({
  count: z.number().int().nonnegative(),
  ceiling: z.number().int().positive(),
  pending: z.number().int().nonnegative(),
  ceilingReachedAt: IsoDateTimeSchema.nullable(),
  memoryMode: z.enum(["none", "persistent"]),
});
export type MemorySummary = z.infer<typeof MemorySummarySchema>;

const content = z.string().trim().min(1).max(MAX_MEMORY_CHARS);
export const MemoryCreateSchema = z.object({ content, type: MemoryTypeSchema }).strict();
export type MemoryCreate = z.infer<typeof MemoryCreateSchema>;
export const MemoryPatchSchema = z.object({ content: content.optional(), type: MemoryTypeSchema.optional() }).strict().refine((b) => b.content !== undefined || b.type !== undefined, "change the text or the type");
export type MemoryPatch = z.infer<typeof MemoryPatchSchema>;
export const MemoryBulkDeleteSchema = z.object({ ids: z.array(z.uuid()).min(1).max(500) }).strict();
export type MemoryBulkDelete = z.infer<typeof MemoryBulkDeleteSchema>;
/** Approve as is (empty body) or edit-and-approve. */
export const MemoryApproveSchema = z.object({ content: content.optional(), type: MemoryTypeSchema.optional() }).strict();
export type MemoryApprove = z.infer<typeof MemoryApproveSchema>;
export const MemoryTeachSchema = z
  .object({ content, type: z.enum(["lesson", "preference"]), executionId: z.uuid().optional(), conversationId: z.uuid().optional() })
  .strict();
export type MemoryTeach = z.infer<typeof MemoryTeachSchema>;
