import { z } from "zod";
import { describeNetworkError, getJson, postJson, type DiscoveredModel, type ProviderVerifier, type VerificationResult, type VerifyInput } from "./verifier.js";

const ModelsSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

/** What Ollama silently uses when a model's `num_ctx` is not set anywhere (R10). */
export const OLLAMA_DEFAULT_NUM_CTX = 4_096;

const PsSchema = z.object({ models: z.array(z.object({ name: z.string().optional(), model: z.string().optional(), context_length: z.number().int().positive().optional() })) });
const ShowSchema = z.object({ parameters: z.string().optional(), capabilities: z.array(z.string()).optional() });

type Window = { contextWindow: number; contextWindowSource: "runtime_probe" | "assumed_default" } | null;
const sameModel = (modelId: string, name: string | undefined): boolean => name !== undefined && (name === modelId || name === `${modelId}:latest`);

/**
 * The EFFECTIVE context window of the models of an Ollama server (R10) — never the trained length from `/api/show`, because Ollama
 * truncates silently to `num_ctx`: the loaded model's `context_length` (`/api/ps`), else the `num_ctx` of its parameters, else Ollama's
 * default of 4,096 (`assumed_default`). A server that does not answer `/api/version` is not Ollama: no window (unknown). Requests go only
 * to the configured server, with its credential.
 */
export async function probeOllamaWindows(baseUrl: string, headers: Record<string, string>, modelIds: readonly string[]): Promise<ReadonlyMap<string, Window>> {
  return (await probeOllama(baseUrl, headers, modelIds)).windows;
}

/**
 * One pass over an Ollama server: the effective context window of each model (above) and whether the server says the model sees images.
 * `/api/show` lists `capabilities` (e.g. ["completion", "vision", "tools"]); a name only hints at it (`qwen3.5` and `gemma4` see images and
 * have no "vl" in the name), so the server's own answer wins. A model whose answer has no capability list is left out of `vision`
 * (the caller then guesses from the name).
 */
export async function probeOllama(baseUrl: string, headers: Record<string, string>, modelIds: readonly string[]): Promise<{ windows: ReadonlyMap<string, Window>; vision: ReadonlyMap<string, boolean> }> {
  const out = new Map<string, Window>();
  const vision = new Map<string, boolean>();
  const origin = new URL(baseUrl).origin;
  try {
    const version = await getJson(`${origin}/api/version`, headers);
    if (version.status < 200 || version.status >= 300 || typeof (version.body as { version?: unknown } | null)?.version !== "string") return { windows: out, vision };
  } catch {
    return { windows: out, vision };
  }
  let loaded: z.infer<typeof PsSchema>["models"] = [];
  try {
    const ps = await getJson(`${origin}/api/ps`, headers);
    const parsed = PsSchema.safeParse(ps.body);
    if (ps.status >= 200 && ps.status < 300 && parsed.success) loaded = parsed.data.models;
  } catch {
    loaded = [];
  }
  for (const modelId of modelIds) {
    const hit = loaded.find((m) => (sameModel(modelId, m.name) || sameModel(modelId, m.model)) && m.context_length !== undefined);
    let numCtx: number | undefined;
    try {
      const show = await postJson(`${origin}/api/show`, headers, { model: modelId });
      const parsed = ShowSchema.safeParse(show.body);
      const ok = show.status >= 200 && show.status < 300 && parsed.success;
      const match = ok ? /^\s*num_ctx\s+(\d+)\s*$/m.exec(parsed.data.parameters ?? "") : null;
      if (match?.[1]) numCtx = Number(match[1]);
      if (ok && parsed.data.capabilities) vision.set(modelId, parsed.data.capabilities.includes("vision"));
    } catch {
      numCtx = undefined;
    }
    if (hit?.context_length) out.set(modelId, { contextWindow: hit.context_length, contextWindowSource: "runtime_probe" });
    else out.set(modelId, numCtx && numCtx > 0 ? { contextWindow: numCtx, contextWindowSource: "runtime_probe" } : { contextWindow: OLLAMA_DEFAULT_NUM_CTX, contextWindowSource: "assumed_default" });
  }
  return { windows: out, vision };
}

const OpenRouterModelsSchema = z.object({
  data: z.array(z.object({
    id: z.string(),
    name: z.string().optional(),
    context_length: z.number().int().positive().nullish(),
    architecture: z.object({ input_modalities: z.array(z.string()).optional(), output_modalities: z.array(z.string()).optional() }).partial().optional(),
    top_provider: z.object({ context_length: z.number().int().positive().nullish(), max_completion_tokens: z.number().int().positive().nullish() }).partial().nullish(),
    supported_parameters: z.array(z.string()).optional(),
  })),
});

/** OpenRouter (https://openrouter.ai/api/v1) speaks the OpenAI protocol, and its model list says what the Ollama probes would otherwise have to find out. */
export const isOpenRouter = (baseUrl: string): boolean => {
  try {
    return new URL(baseUrl).hostname === "openrouter.ai";
  } catch {
    return false;
  }
};

/**
 * The models of OpenRouter that an agent can use: they accept `tools` (an agent without tool calls does nothing) and answer in text. The window, the image
 * input and the output cap come from the list itself, so nothing is guessed from the name and no request goes to the Ollama endpoints.
 * Returns undefined when the body is not an OpenRouter list.
 */
export function openRouterModels(body: unknown): DiscoveredModel[] | undefined {
  const parsed = OpenRouterModelsSchema.safeParse(body);
  if (!parsed.success) return undefined;
  return parsed.data.data
    .filter((m) => (m.supported_parameters ?? []).includes("tools") && (m.architecture?.output_modalities ?? ["text"]).includes("text"))
    .map((m) => {
      const window = m.top_provider?.context_length ?? m.context_length ?? null;
      return {
        modelId: m.id,
        displayName: m.name ?? m.id,
        ...(window ? { contextWindow: window, contextWindowSource: "provider" as const } : {}),
        ...(m.top_provider?.max_completion_tokens ? { maxOutputTokens: m.top_provider.max_completion_tokens } : {}),
        supportsVision: (m.architecture?.input_modalities ?? []).includes("image"),
      };
    });
}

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
      if (isOpenRouter(base)) {
        const models = openRouterModels(body);
        return models ? { ok: true, models } : { ok: false, reason: "unexpected response from the models endpoint", models: [] };
      }
      const parsed = ModelsSchema.safeParse(body);
      if (!parsed.success) return { ok: false, reason: "unexpected response from the models endpoint", models: [] };
      const headers = input.secret ? { authorization: `Bearer ${input.secret}` } : {};
      const probed = await probeOllama(base, headers, parsed.data.data.map((m) => m.id)).catch(() => ({ windows: new Map<string, Window>(), vision: new Map<string, boolean>() }));
      const windows = probed.windows;
      const vision = probed.vision;
      const models: DiscoveredModel[] = parsed.data.data.map((m) => {
        const w = windows.get(m.id);
        const sees = vision.get(m.id);
        return { modelId: m.id, displayName: m.id, ...(w ? { contextWindow: w.contextWindow, contextWindowSource: w.contextWindowSource } : {}), ...(sees !== undefined ? { supportsVision: sees } : {}) };
      });
      return { ok: true, models };
    } catch (e) {
      return { ok: false, reason: describeNetworkError(e), models: [] };
    }
  }
}
