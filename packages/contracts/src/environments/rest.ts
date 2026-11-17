import { z } from "zod";
import { IsoDateTimeSchema } from "../rest/common.js";
import { ResolutionSchema, TemplateManifestSchema } from "./manifest.js";

/** Environment state machine (data-model "Environment state machine"). */
export const ENVIRONMENT_STATES = ["creating", "running", "stopping", "stopped", "starting", "restarting", "failed", "deleting"] as const;
export const EnvironmentStateSchema = z.enum(ENVIRONMENT_STATES);
export type EnvironmentState = z.infer<typeof EnvironmentStateSchema>;

export const IMAGE_STATUSES = ["missing", "building", "ready", "failed"] as const;
export const ImageStatusSchema = z.enum(IMAGE_STATUSES);
export type ImageStatus = z.infer<typeof ImageStatusSchema>;

export const EnvironmentNameSchema = z.string().trim().min(1).max(80);

export const EnvironmentTemplateSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  imageStatus: ImageStatusSchema,
  imageError: z.string().nullable(),
  manifest: TemplateManifestSchema,
});
export type EnvironmentTemplate = z.infer<typeof EnvironmentTemplateSchema>;

export const EnvironmentCreateBodySchema = z
  .object({
    name: EnvironmentNameSchema,
    templateId: z.uuid(),
    cpuCores: z.number().positive().max(64),
    memoryMb: z.number().int().positive().max(1_048_576),
    resolution: ResolutionSchema.optional(),
    startNow: z.boolean().default(true),
  })
  .strict();
export type EnvironmentCreateBody = z.input<typeof EnvironmentCreateBodySchema>;

export const EnvironmentPatchSchema = z
  .object({ name: EnvironmentNameSchema.optional(), cpuCores: z.number().positive().max(64).optional(), memoryMb: z.number().int().positive().max(1_048_576).optional(), resolution: ResolutionSchema.optional() })
  .strict();
export type EnvironmentPatch = z.infer<typeof EnvironmentPatchSchema>;

export const EnvironmentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  templateId: z.uuid(),
  templateKey: z.string(),
  status: EnvironmentStateSchema,
  statusReason: z.string().nullable(),
  cpuCores: z.number(),
  memoryMb: z.number().int(),
  resolution: ResolutionSchema.nullable(),
  /** True while CPU/memory/resolution were changed but the container still runs with the old values (applied on next start). */
  paramsPending: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type Environment = z.infer<typeof EnvironmentSchema>;

export const EnvironmentResourceRefSchema = z.object({ id: z.uuid(), type: z.string(), name: z.string(), status: z.string() });

export const EnvironmentSummarySchema = EnvironmentSchema.extend({ resourceCount: z.number().int().nonnegative() });
export type EnvironmentSummary = z.infer<typeof EnvironmentSummarySchema>;

export const EnvironmentStatsSchema = z.object({ cpuPercent: z.number().nonnegative(), memoryBytes: z.number().nonnegative(), memoryLimitBytes: z.number().nonnegative(), at: IsoDateTimeSchema });
export type EnvironmentStats = z.infer<typeof EnvironmentStatsSchema>;

export const EnvironmentDetailSchema = EnvironmentSchema.extend({
  resources: z.array(EnvironmentResourceRefSchema),
  utilization: EnvironmentStatsSchema.nullable(),
  activeExecutions: z.array(z.object({ id: z.uuid(), agentName: z.string() })),
  /** Agents that hold a grant on one of this environment's resources (they lose it if the environment is deleted). */
  agentsWithAccess: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type EnvironmentDetail = z.infer<typeof EnvironmentDetailSchema>;

export const EnvironmentLogsSchema = z.object({ lines: z.array(z.string()) });
export type EnvironmentLogs = z.infer<typeof EnvironmentLogsSchema>;

// ---- confirmation flow and delete (US5, FR-026) ----------------------------------------------------------------

export const ConfirmQuerySchema = z.object({ confirmToken: z.string().min(1).max(512).optional() }).strict();
export type ConfirmQuery = z.infer<typeof ConfirmQuerySchema>;

export const CONFIRM_ACTIONS = ["environment.stop", "environment.restart", "environment.delete", "resource.delete"] as const;
export const ConfirmActionSchema = z.enum(CONFIRM_ACTIONS);
export type ConfirmAction = z.infer<typeof ConfirmActionSchema>;

export const AffectedExecutionSchema = z.object({ id: z.uuid(), agentName: z.string(), state: z.string() });
export type AffectedExecution = z.infer<typeof AffectedExecutionSchema>;
export const AgentRefSchema = z.object({ id: z.uuid(), name: z.string() });
export type AgentRef = z.infer<typeof AgentRefSchema>;

/** Full `context` of a `409 CONFIRMATION_REQUIRED` problem for lifecycle actions (extends the generic one). */
export const LifecycleConfirmationSchema = z.object({
  action: ConfirmActionSchema,
  target: z.object({ kind: z.enum(["environment", "resource"]), id: z.uuid(), name: z.string() }),
  affected: z.object({ executions: z.array(AffectedExecutionSchema), agents: z.array(AgentRefSchema) }),
  confirmToken: z.string(),
  expiresAt: IsoDateTimeSchema,
});
export type LifecycleConfirmation = z.infer<typeof LifecycleConfirmationSchema>;

export const EnvironmentDeleteResultSchema = z.object({ agentsLosingAccess: z.array(AgentRefSchema) });
export type EnvironmentDeleteResult = z.infer<typeof EnvironmentDeleteResultSchema>;
