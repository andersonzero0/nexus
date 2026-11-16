import { z } from "zod";

export const MIN_PASSPHRASE_LENGTH = 12;
export const MAX_PASSPHRASE_LENGTH = 1024;

export const AuthStateSchema = z.object({ setupRequired: z.boolean(), authenticated: z.boolean() });
export type AuthState = z.infer<typeof AuthStateSchema>;

export const SetupBodySchema = z.object({
  passphrase: z.string().min(MIN_PASSPHRASE_LENGTH).max(MAX_PASSPHRASE_LENGTH),
});
export const LoginBodySchema = z.object({ passphrase: z.string().min(1).max(MAX_PASSPHRASE_LENGTH) });

export const HealthSchema = z.object({
  status: z.enum(["ok", "degraded", "down"]),
  version: z.string(),
  components: z.object({
    db: z.enum(["up", "down"]),
    redis: z.enum(["up", "down"]),
    envRuntime: z.enum(["up", "down", "unknown"]),
    hostBridge: z.enum(["up", "down", "disabled"]).optional(),
  }),
});
export type Health = z.infer<typeof HealthSchema>;

export const SESSION_COOKIE = "nexus_session";
export const CSRF_HEADER = "x-nexus-csrf";
