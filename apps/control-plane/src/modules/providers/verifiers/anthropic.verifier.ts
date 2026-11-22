import { z } from "zod";
import { describeNetworkError, getJson, type ProviderVerifier, type VerificationResult, type VerifyInput } from "./verifier.js";

const ModelsSchema = z.object({
  data: z.array(z.object({ id: z.string(), display_name: z.string().optional(), max_input_tokens: z.number().int().optional(), max_tokens: z.number().int().optional() })),
});

export const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

/** Verifies an Anthropic key against `GET /v1/models` (this is the only call that leaves the machine for it). */
export class AnthropicVerifier implements ProviderVerifier {
  readonly kind = "anthropic";

  async verify(input: VerifyInput): Promise<VerificationResult> {
    if (!input.secret) return { ok: false, reason: "no API key configured", models: [] };
    const base = (input.baseUrl ?? ANTHROPIC_BASE_URL).replace(/\/+$/, "");
    try {
      const { status, body } = await getJson(`${base}/v1/models?limit=100`, { "x-api-key": input.secret, "anthropic-version": "2023-06-01" });
      if (status === 401 || status === 403) return { ok: false, reason: `provider rejected the API key (HTTP ${String(status)})`, models: [] };
      if (status < 200 || status >= 300) return { ok: false, reason: `provider returned HTTP ${String(status)}`, models: [] };
      const parsed = ModelsSchema.safeParse(body);
      if (!parsed.success) return { ok: false, reason: "unexpected response from the models endpoint", models: [] };
      return {
        ok: true,
        models: parsed.data.data.map((m) => ({ modelId: m.id, displayName: m.display_name ?? m.id, contextWindow: m.max_input_tokens ?? null, contextWindowSource: m.max_input_tokens ? ("provider" as const) : null, maxOutputTokens: m.max_tokens ?? null })),
      };
    } catch (e) {
      return { ok: false, reason: describeNetworkError(e), models: [] };
    }
  }
}
