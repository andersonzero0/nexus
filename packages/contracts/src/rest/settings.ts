import { z } from "zod";

export const MONITORING_QUALITIES = ["low", "balanced", "high"] as const;
export const MonitoringQualitySchema = z.enum(MONITORING_QUALITIES);
export type MonitoringQuality = z.infer<typeof MonitoringQualitySchema>;

/** Spec 004 owner profile (FR-013): every field optional; it feeds the context line of the prompt. */
export const PROFILE_UNITS = ["metric", "imperial"] as const;
export const ProfileUnitsSchema = z.enum(PROFILE_UNITS);

export const isValidTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

const addressAs = z.string().trim().min(1).max(80);
const language = z.string().trim().min(1).max(40);
const timezone = z.string().min(1).max(100).refine(isValidTimeZone, "must be an IANA time zone such as America/Sao_Paulo");

export const OwnerProfileSchema = z.object({
  addressAs: addressAs.nullable().default(null),
  language: language.nullable().default(null),
  /** IANA name; null = the host's time zone. */
  timezone: timezone.nullable().default(null),
  units: ProfileUnitsSchema.nullable().default(null),
});
export type OwnerProfile = z.infer<typeof OwnerProfileSchema>;

/** Partial: a missing key keeps the stored value, `null` clears it. */
export const OwnerProfilePatchSchema = z.object({
  addressAs: addressAs.nullable().optional(),
  language: language.nullable().optional(),
  timezone: timezone.nullable().optional(),
  units: ProfileUnitsSchema.nullable().optional(),
}).strict();
export type OwnerProfilePatch = z.infer<typeof OwnerProfilePatchSchema>;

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
  /** Spec 004 (FR-013). */
  profile: OwnerProfileSchema.default(() => OwnerProfileSchema.parse({})),
  /** Read-only: the profile's time zone, else the host's. */
  profileTimezoneEffective: z.string().default("UTC"),
});
export type UserSettings = z.infer<typeof UserSettingsSchema>;

/**
 * Built field by field: a `.partial()` of the schema above would apply each field's default to a missing key, so a patch of one
 * setting would silently reset the others.
 */
export const UserSettingsPatchSchema = z.object({
  monitoring_quality: MonitoringQualitySchema,
  resource_wait_limit_s: z.number().int().positive().nullable(),
  approval_expiry_s: z.number().int().positive().nullable(),
  retention_execution_days: z.number().int().positive().nullable(),
  retention_visual_days: z.number().int().nonnegative(),
  retention_model_capture_days: z.number().int().nonnegative(),
  model_capture_enabled: z.boolean(),
  profile: OwnerProfilePatchSchema,
}).partial().strict();
export type UserSettingsPatch = z.infer<typeof UserSettingsPatchSchema>;

export const DEFAULT_USER_SETTINGS: UserSettings = UserSettingsSchema.parse({});
