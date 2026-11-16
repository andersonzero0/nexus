import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

/** `agent_memory_items.content` upper bound (data-model). */
export const MAX_MEMORY_CHARS = 4000;

export const MemoryItemSchema = z.object({
  id: z.uuid(),
  content: z.string().min(1).max(MAX_MEMORY_CHARS),
  sourceExecutionId: z.uuid().nullable(),
  createdAt: IsoDateTimeSchema,
});
export type MemoryItem = z.infer<typeof MemoryItemSchema>;
