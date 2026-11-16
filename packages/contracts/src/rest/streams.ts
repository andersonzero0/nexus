import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

export const STREAM_MODES = ["view", "control"] as const;
export const StreamModeSchema = z.enum(STREAM_MODES);
export type StreamMode = z.infer<typeof StreamModeSchema>;

export const STREAM_QUALITIES = ["low", "balanced", "high"] as const;
export const StreamQualitySchema = z.enum(STREAM_QUALITIES);
export type StreamQuality = z.infer<typeof StreamQualitySchema>;

/** Selkies encoder settings per quality level (research R7; verified in spike S2). */
export const STREAM_QUALITY_SETTINGS: Readonly<Record<StreamQuality, { framerate: number; video_crf: number }>> = {
  low: { framerate: 15, video_crf: 35 },
  balanced: { framerate: 30, video_crf: 25 },
  high: { framerate: 60, video_crf: 18 },
};

export const StreamSessionRequestSchema = z.object({ mode: StreamModeSchema }).strict();
export const StreamSessionSchema = z.object({ streamPath: z.string(), token: z.string(), expiresAt: IsoDateTimeSchema, quality: StreamQualitySchema });
export type StreamSession = z.infer<typeof StreamSessionSchema>;
