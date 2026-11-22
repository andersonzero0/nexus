import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { ExecutionSummarySchema } from "./executions.js";
import { ExecutionStateSchema } from "../ws/events.js";

export const MAX_HISTORY_REPLIES = 20;

/** `GET /history?agentId&from&to&limit=50&cursor` (contracts/rest-api.md "History"). */
export const HistoryQuerySchema = z.object({
  agentId: z.uuid().optional(),
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
  /** Additive: a state filter applies to tasks only, so conversations are left out when it is set. */
  state: ExecutionStateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).optional(),
});
export type HistoryQuery = z.infer<typeof HistoryQuerySchema>;

export const HistoryConversationReplySchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  state: ExecutionStateSchema,
  createdAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema.nullable(),
  task: z.string(),
});

/** Tool-using replies only, newest first, max 20; a conversation appears only with `toolTurns ≥ 1`; `sortAt = lastToolTurnAt`. */
export const HistoryItemSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("execution"), sortAt: IsoDateTimeSchema, execution: ExecutionSummarySchema }),
  z.object({
    kind: z.literal("conversation"),
    sortAt: IsoDateTimeSchema,
    conversation: z.object({
      id: z.uuid(),
      title: z.string(),
      agent: z.object({ id: z.uuid(), name: z.string() }),
      toolTurns: z.number().int().positive(),
      lastToolTurnAt: IsoDateTimeSchema,
      costUsd: z.number().nonnegative(),
      costPartial: z.boolean(),
      replies: z.array(HistoryConversationReplySchema).max(MAX_HISTORY_REPLIES),
    }),
  }),
]);
export type HistoryItem = z.infer<typeof HistoryItemSchema>;
export const HistoryPageSchema = z.object({ items: z.array(HistoryItemSchema), nextCursor: z.string().nullable() });
export type HistoryPage = z.infer<typeof HistoryPageSchema>;
