import { z } from "zod";
import { IsoDateTimeSchema } from "./common.js";

/** Built-in provider kinds. The set is extensible through `ModelProviderRegistry` (FR-009, Principle IV). */
export const BUILTIN_PROVIDER_KINDS = ["anthropic", "openai_compatible"] as const;
export type BuiltinProviderKind = (typeof BUILTIN_PROVIDER_KINDS)[number];

/** Registry-validated string: new kinds are additive and need no change to agent, execution or permission code. */
export const ProviderKindSchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, "kind must be a lowercase identifier");
export type ProviderKind = z.infer<typeof ProviderKindSchema>;

export const PROVIDER_STATUSES = ["unverified", "valid", "invalid"] as const;
export const ProviderStatusSchema = z.enum(PROVIDER_STATUSES);
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

export const PRICE_SOURCES = ["published", "user", "none"] as const;
export const PriceSourceSchema = z.enum(PRICE_SOURCES);
export type PriceSource = z.infer<typeof PriceSourceSchema>;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** True when the URL is plain http(s) addressed to the loopback interface. */
export function isLoopbackUrl(raw: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(raw).hostname);
  } catch {
    return false;
  }
}

/** `base_url`: https, or http on loopback only (data-model `provider_credentials`). */
export const BaseUrlSchema = z
  .string()
  .max(2048)
  .refine((v) => {
    try {
      const u = new URL(v);
      if (u.username || u.password) return false;
      return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname));
    } catch {
      return false;
    }
  }, "base URL must be https, or http on a loopback host, without embedded credentials");

export const LabelSchema = z.string().trim().min(1).max(80);

/** Static description of a model provider kind. A new adapter registers one of these (extension contract). */
export interface ModelProviderSpec {
  readonly kind: string;
  readonly displayName: string;
  readonly baseUrlRequired: boolean;
  readonly secretRequired: boolean;
  /** Whether prompts leave the machine for this configuration (FR-011). */
  sendsDataExternally(baseUrl: string | null): boolean;
}

/** Registry of provider kinds shared by the control plane (verification, validation) and the runtime (engines). */
export class ModelProviderRegistry {
  private readonly specs = new Map<string, ModelProviderSpec>();

  register(spec: ModelProviderSpec): this {
    if (this.specs.has(spec.kind)) throw new Error(`Model provider kind already registered: ${spec.kind}`);
    this.specs.set(spec.kind, spec);
    return this;
  }

  get(kind: string): ModelProviderSpec | undefined {
    return this.specs.get(kind);
  }

  has(kind: string): boolean {
    return this.specs.has(kind);
  }

  kinds(): string[] {
    return [...this.specs.keys()];
  }
}

export const ANTHROPIC_PROVIDER_SPEC: ModelProviderSpec = {
  kind: "anthropic",
  displayName: "Anthropic",
  baseUrlRequired: false,
  secretRequired: true,
  sendsDataExternally: () => true,
};

export const OPENAI_COMPATIBLE_PROVIDER_SPEC: ModelProviderSpec = {
  kind: "openai_compatible",
  displayName: "OpenAI-compatible (local or hosted)",
  baseUrlRequired: true,
  secretRequired: false,
  sendsDataExternally: (baseUrl) => baseUrl === null || !isLoopbackUrl(baseUrl),
};

/** Registry preloaded with the built-in kinds. */
export function createModelProviderRegistry(): ModelProviderRegistry {
  return new ModelProviderRegistry().register(ANTHROPIC_PROVIDER_SPEC).register(OPENAI_COMPATIBLE_PROVIDER_SPEC);
}

export const ProviderCredentialSchema = z.object({
  id: z.uuid(),
  kind: ProviderKindSchema,
  label: LabelSchema,
  baseUrl: z.string().nullable(),
  /** Last 4 characters only; the secret itself is never returned (FR-007). */
  secretHint: z.string().max(8).nullable(),
  status: ProviderStatusSchema,
  statusReason: z.string().nullable(),
  sendsDataExternally: z.boolean(),
  lastVerifiedAt: IsoDateTimeSchema.nullable(),
});
export type ProviderCredential = z.infer<typeof ProviderCredentialSchema>;

export const ProviderCreateSchema = z
  .object({
    kind: ProviderKindSchema,
    label: LabelSchema,
    baseUrl: BaseUrlSchema.optional(),
    secret: z.string().min(1).max(4096).optional(),
  })
  .strict();
export type ProviderCreate = z.infer<typeof ProviderCreateSchema>;

export const ProviderPatchSchema = z
  .object({
    label: LabelSchema.optional(),
    baseUrl: BaseUrlSchema.optional(),
    secret: z.string().min(1).max(4096).optional(),
  })
  .strict();
export type ProviderPatch = z.infer<typeof ProviderPatchSchema>;

export const ProviderDeleteResultSchema = z.object({
  affectedAgents: z.array(z.object({ id: z.uuid(), name: z.string() })),
});
export type ProviderDeleteResult = z.infer<typeof ProviderDeleteResultSchema>;

const Price = z.number().nonnegative().max(1_000_000);

export const ModelCatalogEntrySchema = z.object({
  id: z.uuid(),
  providerCredentialId: z.uuid(),
  modelId: z.string().min(1),
  displayName: z.string(),
  available: z.boolean(),
  contextWindow: z.number().int().positive().nullable(),
  /** Spec 003: where the window came from (`provider` | `runtime_probe` | `assumed_default`); null when unknown (additive). */
  contextWindowSource: z.enum(["provider", "runtime_probe", "assumed_default"]).nullable().optional(),
  maxOutputTokens: z.number().int().positive().nullable(),
  priceInputPerMTok: Price.nullable(),
  priceOutputPerMTok: Price.nullable(),
  priceCacheReadPerMTok: Price.nullable(),
  priceSource: PriceSourceSchema,
  /** Image pipeline: whether the model is sent images. `detected` is a guess from the name; `owner` is the owner's choice and survives a refresh. */
  supportsVision: z.boolean(),
  visionSource: z.enum(["detected", "owner"]),
  refreshedAt: IsoDateTimeSchema,
});
export type ModelCatalogEntry = z.infer<typeof ModelCatalogEntrySchema>;

export const PricingPatchSchema = z
  .object({ inputPerMTok: Price, outputPerMTok: Price, cacheReadPerMTok: Price.optional() })
  .strict();
export type PricingPatch = z.infer<typeof PricingPatchSchema>;

export const VisionPatchSchema = z.object({ supportsVision: z.boolean() }).strict();
export type VisionPatch = z.infer<typeof VisionPatchSchema>;

export const ModelsQuerySchema = z.object({ refresh: z.enum(["true", "false"]).optional() });

/** Third, fake provider kind used to prove extensibility (T109) and for deterministic dev/test runs. */
export const SCRIPTED_PROVIDER_SPEC: ModelProviderSpec = {
  kind: "scripted",
  displayName: "Scripted (deterministic, local)",
  baseUrlRequired: false,
  secretRequired: false,
  sendsDataExternally: () => false,
};
