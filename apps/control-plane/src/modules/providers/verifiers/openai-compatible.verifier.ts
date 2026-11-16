import { z } from "zod";
import { describeNetworkError, getJson, type ProviderVerifier, type VerificationResult, type VerifyInput } from "./verifier.js";

const ModelsSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

/** Verifies any OpenAI-compatible endpoint (Ollama, llama.cpp, vLLM, …) via `GET {baseUrl}/models`. */
export class OpenAiCompatibleVerifier implements ProviderVerifier {
  readonly kind = "openai_compatible";

  async verify(input: VerifyInput): Promise<VerificationResult> {
    if (!input.baseUrl) return { ok: false, reason: "no base URL configured", models: [] };
    const base = input.baseUrl.replace(/\/+$/, "");
    try {
      const { status, body } = await getJson(`${base}/models`, input.secret ? { authorization: `Bearer ${input.secret}` } : {});
      if (status === 401 || status === 403) return { ok: false, reason: `endpoint rejected the credentials (HTTP ${String(status)})`, models: [] };
      if (status < 200 || status >= 300) return { ok: false, reason: `endpoint returned HTTP ${String(status)}`, models: [] };
      const parsed = ModelsSchema.safeParse(body);
      if (!parsed.success) return { ok: false, reason: "unexpected response from the models endpoint", models: [] };
      return { ok: true, models: parsed.data.data.map((m) => ({ modelId: m.id, displayName: m.id })) };
    } catch (e) {
      return { ok: false, reason: describeNetworkError(e), models: [] };
    }
  }
}
