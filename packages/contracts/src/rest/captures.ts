import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

export const CAPTURE_PHASES = ["after_action", "fallback_poll", "manual"] as const;
export const VisualCaptureSchema = z.object({
  id: z.uuid(),
  executionId: z.uuid().nullable(),
  resourceId: z.uuid(),
  toolInvocationId: z.uuid().nullable(),
  eventSeq: z.number().int().positive().nullable(),
  phase: z.enum(CAPTURE_PHASES),
  capturedAt: IsoDateTimeSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type VisualCapture = z.infer<typeof VisualCaptureSchema>;
