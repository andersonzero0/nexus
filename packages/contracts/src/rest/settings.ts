import { z } from "zod";

export const MONITORING_QUALITIES = ["low", "balanced", "high"] as const;
export const MonitoringQualitySchema = z.enum(MONITORING_QUALITIES);
export type MonitoringQuality = z.infer<typeof MonitoringQualitySchema>;

/** data-model `user_settings`; the defaults below are quoted from data-model.md. */
export const UserSettingsSchema = z.object({
  monitoring_quality: MonitoringQualitySchema.default("balanced"),
  /** Seconds an execution waits for an exclusive resource before failing; null = wait indefinitely. */
  resource_wait_limit_s: z.number().int().positive().nullable().default(600),
  /** Seconds before a pending approval expires (resolves as rejection); null = never. */
  approval_expiry_s: z.number().int().positive().nullable().default(null),
  retention_execution_days: z.number().int().positive().nullable().default(null),
  retention_visual_days: z.number().int().nonnegative().default(30),
  retention_model_capture_days: z.number().int().nonnegative().default(30),
  model_capture_enabled: z.boolean().default(true),
});
export type UserSettings = z.infer<typeof UserSettingsSchema>;

export const UserSettingsPatchSchema = UserSettingsSchema.partial().strict();
export type UserSettingsPatch = z.infer<typeof UserSettingsPatchSchema>;

export const DEFAULT_USER_SETTINGS: UserSettings = UserSettingsSchema.parse({});
