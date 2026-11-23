import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";
import { ResourceTypeSchema } from "../catalog/capabilities.js";

export const AGENT_STATUSES = ["enabled", "disabled", "misconfigured"] as const;
export const AgentStatusSchema = z.enum(AGENT_STATUSES);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const MEMORY_MODES = ["none", "persistent"] as const;
export const MemoryModeSchema = z.enum(MEMORY_MODES);
export type MemoryMode = z.infer<typeof MemoryModeSchema>;

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** `model_settings` (data-model `agents`). Provider-specific keys are validated per kind by the provider adapter. */
export const ModelSettingsSchema = z.object({
  effort: z.enum(EFFORTS).default("medium"),
  maxOutputTokens: z.number().int().min(1).max(200_000).default(4096),
  thinkingDisplay: z.enum(["omitted", "summarized"]).default("omitted"),
  refusalFallback: z.boolean().default(false),
});
export type ModelSettings = z.infer<typeof ModelSettingsSchema>;

/** Per-agent limits (FR-021): steps 1–500, duration 10–86,400 s, optional spend ceiling (null = none). */
export const LimitsSchema = z.object({
  maxSteps: z.number().int().min(1).max(500).default(50),
  maxDurationS: z.number().int().min(10).max(86_400).default(1800),
  maxSpendUsd: z.number().positive().max(100_000).nullable().default(null),
});
export type Limits = z.infer<typeof LimitsSchema>;

export const AgentNameSchema = z.string().trim().min(1).max(80);

export const AgentCreateSchema = z
  .object({
    name: AgentNameSchema,
    description: z.string().max(2000).default(""),
    instructions: z.string().max(100_000).default(""),
    providerCredentialId: z.uuid().nullable().default(null),
    modelId: z.string().min(1).max(200).nullable().default(null),
    modelSettings: ModelSettingsSchema.default(() => ModelSettingsSchema.parse({})),
    memoryMode: MemoryModeSchema.default("none"),
    limits: LimitsSchema.default(() => LimitsSchema.parse({})),
    toolKeys: z.array(z.string().min(1).max(200)).max(200).default([]),
  })
  .strict();
export type AgentCreate = z.input<typeof AgentCreateSchema>;
export type AgentCreateParsed = z.output<typeof AgentCreateSchema>;

export const AgentPatchSchema = z
  .object({
    name: AgentNameSchema.optional(),
    description: z.string().max(2000).optional(),
    instructions: z.string().max(100_000).optional(),
    providerCredentialId: z.uuid().nullable().optional(),
    modelId: z.string().min(1).max(200).nullable().optional(),
    modelSettings: ModelSettingsSchema.optional(),
    memoryMode: MemoryModeSchema.optional(),
    limits: LimitsSchema.optional(),
    toolKeys: z.array(z.string().min(1).max(200)).max(200).optional(),
    ifVersion: z.number().int().nonnegative(),
  })
  .strict();
export type AgentPatch = z.infer<typeof AgentPatchSchema>;

export const AgentSchema = z.object({
  id: z.uuid(),
  name: AgentNameSchema,
  description: z.string(),
  instructions: z.string(),
  enabled: z.boolean(),
  status: AgentStatusSchema,
  statusReasons: z.array(z.string()),
  providerCredentialId: z.uuid().nullable(),
  modelId: z.string().nullable(),
  modelSettings: ModelSettingsSchema,
  memoryMode: MemoryModeSchema,
  limits: LimitsSchema,
  toolKeys: z.array(z.string()),
  version: z.number().int().nonnegative(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type Agent = z.infer<typeof AgentSchema>;

export const AgentSummarySchema = AgentSchema.pick({
  id: true,
  name: true,
  description: true,
  enabled: true,
  status: true,
  statusReasons: true,
  modelId: true,
  memoryMode: true,
  updatedAt: true,
}).extend({ providerLabel: z.string().nullable() });
export type AgentSummary = z.infer<typeof AgentSummarySchema>;

export const AgentListQuerySchema = z.object({ status: AgentStatusSchema.optional() });

export const AgentDisableSchema = z.object({ runningExecutions: z.enum(["cancel", "let_finish"]).default("let_finish") }).strict();
export type AgentDisable = z.infer<typeof AgentDisableSchema>;

export const AgentDeleteQuerySchema = z.object({ deleteHistory: z.enum(["true", "false"]).optional() });

/** FR-006: what an agent can reach. US3 fills `resources`; US1 reports tools only. */
export const AgentAccessSchema = z.object({
  tools: z.array(
    z.object({
      key: z.string(),
      kind: z.enum(["global", "resource", "mcp"]),
      usable: z.boolean(),
      reason: z.string().nullable(),
    }),
  ),
  resources: z.array(
    z.object({
      resource: z.object({ id: z.uuid(), name: z.string(), type: ResourceTypeSchema, status: z.string() }),
      grant: z.object({ id: z.uuid(), restrictions: z.record(z.string(), z.unknown()).nullable() }),
      capabilities: z.array(z.string()),
      toolsUsable: z.array(z.string()),
    }),
  ),
  warnings: z.array(z.string()),
});
export type AgentAccess = z.infer<typeof AgentAccessSchema>;

export const ToolSummarySchema = z.object({
  id: z.uuid(),
  key: z.string(),
  name: z.string(),
  description: z.string(),
  kind: z.enum(["global", "resource", "mcp"]),
  resourceType: ResourceTypeSchema.nullable(),
  capability: z
    .object({ key: z.string(), access: z.enum(["read", "write"]), sensitivity: z.enum(["low", "medium", "high"]) })
    .nullable(),
  enabled: z.boolean(),
  /** Spec 004: the selection group (`type:<resourceType>`, `integration:<id>`, `memory`, `utility`); the pins picker groups by it. */
  group: z.string().optional(),
});
export type ToolSummary = z.infer<typeof ToolSummarySchema>;
