import { z } from "zod";
import { ProviderKindSchema } from "../rest/providers.js";
import { ModelSettingsSchema } from "../rest/agents.js";
import { ToolManifestEntrySchema, TranscriptEntrySchema } from "./claim.js";

/** Spec 004 prompt tests (runtime-gateway.md §5): a dry run of one model step, never an execution. */
export const PROMPT_TESTS_QUEUE = "prompt-tests";
export const PROMPT_TEST_TIMEOUT_MS = 60_000;

/** The job carries no secret and no text: only the id. */
export const PromptTestJobSchema = z.object({ testId: z.uuid(), enqueuedAt: z.iso.datetime({ offset: true }) });
export type PromptTestJob = z.infer<typeof PromptTestJobSchema>;

export const PromptTestClaimRequestSchema = z.object({ runnerId: z.string().min(1).max(200) });
export type PromptTestClaimRequest = z.infer<typeof PromptTestClaimRequestSchema>;

export const PromptTestBundleSchema = z.object({
  testId: z.uuid(),
  /** Per-test token: only its hash is stored; revoked by `/result`. */
  testToken: z.string().min(16),
  model: z.object({
    providerKind: ProviderKindSchema,
    baseUrl: z.string().optional(),
    apiKey: z.string().optional(),
    modelId: z.string(),
    settings: ModelSettingsSchema,
  }),
  /** Exactly what a run with this configuration and request would receive. */
  system: z.string(),
  tools: z.array(ToolManifestEntrySchema),
  transcript: z.array(TranscriptEntrySchema).length(1),
  timeoutMs: z.literal(PROMPT_TEST_TIMEOUT_MS),
});
export type PromptTestBundle = z.infer<typeof PromptTestBundleSchema>;

export const PromptTestResultRequestSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("done"),
    text: z.string().max(100_000),
    toolCalls: z.array(z.object({ name: z.string().min(1).max(200), input: z.unknown() })).max(50),
    usage: z.object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() }),
    durationMs: z.number().int().nonnegative(),
  }),
  z.object({ outcome: z.literal("failed"), error: z.object({ code: z.string().min(1).max(100), message: z.string().max(2000) }) }),
]);
export type PromptTestResultRequest = z.infer<typeof PromptTestResultRequestSchema>;
