import { z } from "zod";
import { OwnerLabelSchema } from "./prompt.js";

/** Spec 004, FR-059–FR-062: owner labels on a run and the per-agent quality view (contracts/rest-api.md "Quality"). */

export const LabelCreateSchema = z.object({ label: OwnerLabelSchema, note: z.string().max(500).optional() }).strict();
export type LabelCreate = z.infer<typeof LabelCreateSchema>;

export const LabelViewSchema = z.object({ label: OwnerLabelSchema, note: z.string().nullable(), createdAt: z.iso.datetime({ offset: true }) });
export type LabelView = z.infer<typeof LabelViewSchema>;

export const RateSchema = z.object({ count: z.number().int().nonnegative(), rate: z.number().min(0).nullable() });
export type Rate = z.infer<typeof RateSchema>;

export const QualityRowSchema = z.object({
  runs: z.number().int().nonnegative(),
  nameRejection: RateSchema,
  endedAfterFailure: RateSchema,
  recovered: RateSchema,
  permissionDenied: RateSchema,
  labels: z.object({ invented: RateSchema, doneWithoutDoing: RateSchema, beyondRequest: RateSchema, other: RateSchema }),
});
export type QualityRow = z.infer<typeof QualityRowSchema>;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const QualityViewSchema = z.object({
  period: z.object({ from: Day, to: Day }),
  totals: QualityRowSchema,
  byBase: z.array(QualityRowSchema.extend({ baseMode: z.string(), baseVersion: z.number().int().nonnegative() })),
  byModel: z.array(QualityRowSchema.extend({ modelId: z.string() })),
  current: z.object({ baseMode: z.string(), baseVersion: z.number().int().nonnegative() }).nullable(),
  comparison: z.object({ current: QualityRowSchema, previous: QualityRowSchema.nullable(), previousVersion: z.number().int().nonnegative().nullable() }).nullable(),
});
export type QualityView = z.infer<typeof QualityViewSchema>;

export const QualityQuerySchema = z.object({ from: Day.optional(), to: Day.optional() }).strict();
export type QualityQuery = z.infer<typeof QualityQuerySchema>;
