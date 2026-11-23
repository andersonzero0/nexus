import { z } from "zod";
import { ToolManifestEntrySchema } from "../internal/claim.js";

/** Spec 004 run-level prompt schemas (contracts/rest-api.md "Run prompt record"). */
export const PROMPT_LAYER_KINDS = ["base", "context", "card", "memory", "instructions"] as const;
export const PromptLayerKindSchema = z.enum(PROMPT_LAYER_KINDS);
export type PromptLayerKind = z.infer<typeof PromptLayerKindSchema>;

export const PromptLayerSizesSchema = z.object({
  layers: z.array(z.object({ kind: PromptLayerKindSchema, tokens: z.number().int().nonnegative() })),
  totalTokens: z.number().int().nonnegative(),
});
export type PromptLayerSizes = z.infer<typeof PromptLayerSizesSchema>;

export const ToolManifestEntryProjectedSchema = ToolManifestEntrySchema;
export type ToolManifestEntryProjected = z.infer<typeof ToolManifestEntryProjectedSchema>;

export const TOOL_LEFT_OUT_REASONS = ["group_not_selected", "over_budget", "pin_not_permitted", "not_usable"] as const;
export const ToolLeftOutSchema = z.object({
  key: z.string().min(1),
  reason: z.enum(TOOL_LEFT_OUT_REASONS),
  detail: z.string().max(500).optional(),
});
export type ToolLeftOut = z.infer<typeof ToolLeftOutSchema>;

export const BASE_MODES = ["default", "custom", "off"] as const;
export const BaseModeSchema = z.enum(BASE_MODES);
export type BaseMode = z.infer<typeof BaseModeSchema>;

export const BasePromptVersionSchema = z.object({
  version: z.number().int().positive(),
  publishedAt: z.string().min(1),
  coreText: z.string().min(1),
  memoryRulesText: z.string().min(1),
  tokens: z.object({ core: z.number().int().nonnegative(), withMemoryRules: z.number().int().nonnegative() }),
});
export type BasePromptVersion = z.infer<typeof BasePromptVersionSchema>;

export const MEMORY_TYPES = ["preference", "lesson", "fact"] as const;
export const MemoryTypeSchema = z.enum(MEMORY_TYPES);
export type MemoryType = z.infer<typeof MemoryTypeSchema>;

export const RUN_AIDS = ["tools.find", "output.read", "resources.list"] as const;
export const RunAidSchema = z.enum(RUN_AIDS);

export const REMINDER_KINDS = ["failure", "denial"] as const;
export const ReminderKindSchema = z.enum(REMINDER_KINDS);
export type ReminderKind = z.infer<typeof ReminderKindSchema>;

/** `GET /executions/:id/prompt`. `404` for executions without a record (started before spec 004). */
export const RunPromptRecordSchema = z.object({
  baseMode: BaseModeSchema,
  baseVersion: z.number().int().positive().nullable(),
  layers: z.array(z.object({ kind: PromptLayerKindSchema, tokens: z.number().int().nonnegative() })),
  totalTokens: z.number().int().nonnegative(),
  system: z.string(),
  memory: z.array(z.object({ ref: z.string().regex(/^m\d+$/), type: MemoryTypeSchema, itemId: z.uuid().nullable() })),
  toolsSent: z.array(z.string()),
  toolsFound: z.array(z.string()).max(8),
  aids: z.array(z.string()),
  toolsLeftOut: z.array(ToolLeftOutSchema),
  reductions: z.array(z.string()),
  excerptChars: z.number().int().positive(),
  reminder: z.object({ sentAt: z.iso.datetime({ offset: true }), kind: ReminderKindSchema }).nullable(),
  frameRefresh: z.string().nullable(),
});
export type RunPromptRecord = z.infer<typeof RunPromptRecordSchema>;

export const OWNER_LABELS = ["invented", "done_without_doing", "beyond_request", "other"] as const;
export const OwnerLabelSchema = z.enum(OWNER_LABELS);
export type OwnerLabel = z.infer<typeof OwnerLabelSchema>;

// ---- Agent prompt settings (FR-014–FR-018, FR-039, FR-043, FR-048, FR-053) -----------------------------------------------

export const CUSTOM_BASE_MAX_CHARS = 8000;

export const AgentPromptSettingsSchema = z.object({
  baseMode: BaseModeSchema,
  /** Kept while the mode is not Custom, so switching back restores it. */
  customText: z.string().nullable(),
  customBasedOnVersion: z.number().int().positive().nullable(),
  currentDefaultVersion: z.number().int().positive(),
  /** Custom only: current > based-on and not dismissed. */
  newerDefault: z.object({ version: z.number().int().positive(), publishedAt: z.string() }).nullable(),
  remindersEnabled: z.boolean(),
  memory: z.object({ lessonReview: z.boolean(), ceiling: z.number().int().min(10).max(1000) }),
  tools: z.object({
    selectionEnabled: z.boolean(),
    limitCount: z.number().int().min(1).max(64),
    limitTokens: z.number().int().min(200).max(20000),
    pinned: z.array(z.string().min(1)).max(20),
  }),
  rev: z.number().int().positive(),
});
export type AgentPromptSettings = z.infer<typeof AgentPromptSettingsSchema>;

/** Partial; `rev` is optional optimistic concurrency (`409 VERSION_CONFLICT` on mismatch). */
export const AgentPromptSettingsPatchSchema = z.object({
  baseMode: BaseModeSchema.optional(),
  customText: z.string().max(CUSTOM_BASE_MAX_CHARS).optional(),
  remindersEnabled: z.boolean().optional(),
  memory: z.object({ lessonReview: z.boolean().optional(), ceiling: z.number().int().min(10).max(1000).optional() }).strict().optional(),
  tools: z.object({
    selectionEnabled: z.boolean().optional(),
    limitCount: z.number().int().min(1).max(64).optional(),
    limitTokens: z.number().int().min(200).max(20000).optional(),
    pinned: z.array(z.string().min(1)).max(20).optional(),
  }).strict().optional(),
  rev: z.number().int().positive().optional(),
}).strict();
export type AgentPromptSettingsPatch = z.infer<typeof AgentPromptSettingsPatchSchema>;

// ---- Preview (FR-019/020) and Test (FR-021) --------------------------------------------------------------------------------

export const PromptTestConfigSchema = z.object({
  baseMode: BaseModeSchema,
  customText: z.string().max(CUSTOM_BASE_MAX_CHARS).optional(),
});
export type PromptTestConfig = z.infer<typeof PromptTestConfigSchema>;

export const PROMPT_SAMPLE_MAX_CHARS = 4000;

export const PromptPreviewRequestSchema = z.object({
  sampleRequest: z.string().max(PROMPT_SAMPLE_MAX_CHARS).optional(),
  /** Unsaved edits of the base: nothing is stored. */
  override: PromptTestConfigSchema.optional(),
}).strict();
export type PromptPreviewRequest = z.infer<typeof PromptPreviewRequestSchema>;

export const TOOL_SENT_WHY = ["all", "platform_pin", "pinned", "group", "aid"] as const;

export const PromptPreviewSchema = z.object({
  layers: z.array(z.object({ kind: PromptLayerKindSchema, text: z.string(), tokens: z.number().int().nonnegative() })),
  /** Exactly the layers' texts joined as the model receives it. */
  system: z.string(),
  totalTokens: z.number().int().nonnegative(),
  tools: z.object({
    sent: z.array(z.object({ key: z.string(), tokens: z.number().int().nonnegative(), why: z.enum(TOOL_SENT_WHY), group: z.string().optional() })),
    leftOut: z.array(ToolLeftOutSchema),
    totalTokens: z.number().int().nonnegative(),
    selectionActive: z.boolean(),
  }),
  memory: z.array(z.object({ ref: z.string(), type: z.string(), score: z.number() })),
  reductions: z.array(z.string()),
  fits: z.boolean(),
  limitTokens: z.number().int().nullable(),
  windowTokens: z.number().int().nullable(),
  /** false → "selection shown for an empty request" (FR-020). */
  sampleRequestUsed: z.boolean(),
  /** The preview reads current grants: renamed or removed resources show as they are now. */
  basedOnCurrentGrants: z.literal(true),
  baseVersion: z.number().int().positive().nullable(),
});
export type PromptPreview = z.infer<typeof PromptPreviewSchema>;

export const PromptTestCreateSchema = z.object({
  sampleMessage: z.string().min(1).max(PROMPT_SAMPLE_MAX_CHARS),
  configs: z.array(PromptTestConfigSchema.extend({ label: z.enum(["A", "B"]) })).min(1).max(2),
}).strict();
export type PromptTestCreate = z.infer<typeof PromptTestCreateSchema>;

export const PromptTestCreatedSchema = z.object({ groupId: z.uuid(), tests: z.array(z.object({ id: z.uuid(), label: z.enum(["A", "B"]) })) });
export type PromptTestCreated = z.infer<typeof PromptTestCreatedSchema>;

export const PROMPT_TEST_STATES = ["queued", "running", "done", "failed", "expired"] as const;
export const PROMPT_TEST_VERDICTS = ["will_run", "would_ask_approval", "would_be_denied"] as const;

export const PromptTestResultSchema = z.object({
  text: z.string(),
  toolCalls: z.array(z.object({ name: z.string(), input: z.unknown(), verdict: z.enum(PROMPT_TEST_VERDICTS), reason: z.string().optional() })),
  durationMs: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
});

export const PromptTestViewSchema = z.object({
  id: z.uuid(),
  label: z.enum(["A", "B"]),
  groupId: z.uuid(),
  state: z.enum(PROMPT_TEST_STATES),
  config: PromptTestConfigSchema,
  promptTokens: z.number().int().nonnegative(),
  result: PromptTestResultSchema.optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
});
export type PromptTestView = z.infer<typeof PromptTestViewSchema>;
