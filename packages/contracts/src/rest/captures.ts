import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

export const CAPTURE_PHASES = ["after_action", "fallback_poll", "manual"] as const;
/** Where an image of a turn came from (image pipeline). `upload` is reserved for the owner's own attachments. */
export const CAPTURE_SOURCES = ["screenshot", "tool_result", "mcp", "upload"] as const;
export type CaptureSource = (typeof CAPTURE_SOURCES)[number];
export const VisualCaptureSchema = z.object({
  id: z.uuid(),
  executionId: z.uuid().nullable(),
  resourceId: z.uuid().nullable(),
  source: z.enum(CAPTURE_SOURCES),
  toolInvocationId: z.uuid().nullable(),
  eventSeq: z.number().int().positive().nullable(),
  phase: z.enum(CAPTURE_PHASES),
  capturedAt: IsoDateTimeSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type VisualCapture = z.infer<typeof VisualCaptureSchema>;
