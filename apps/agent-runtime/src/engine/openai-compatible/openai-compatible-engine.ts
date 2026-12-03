import {
  CONTEXT_WINDOW_EXCEEDED, EngineAbortedError, EngineError, type EngineRequest, type EngineResult, isContextWindowError, providerErrorMessage,
  type ReasoningEngine, ToolNameMap,
} from "../port.js";
import { mapTranscriptToOpenAI } from "./map-transcript.js";

interface OpenAIResponse {
  choices?: Array<{ finish_reason?: string; message?: { content?: string | null; reasoning?: string | null; reasoning_content?: string | null; tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }> } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** OpenAI-chat-compatible adapter for local endpoints such as Ollama. It only returns requested tools. */
export class OpenAICompatibleEngine implements ReasoningEngine {
  readonly kind = "openai-compatible";
  constructor(private readonly config: { readonly baseUrl: string; readonly apiKey?: string }) {}

  async step(req: EngineRequest): Promise<EngineResult> {
    const names = new ToolNameMap(req.tools);
    const body = {
      model: req.modelId,
      messages: [{ role: "system", content: req.system }, ...mapTranscriptToOpenAI(req.messages, { supportsImages: req.imageMode === "native", ...(req.maxImages !== undefined ? { maxImages: req.maxImages } : {}) })],
      tools: req.tools.map((tool) => ({ type: "function", function: { name: ToolNameMap.encode(tool.key), description: tool.description, parameters: tool.inputSchema } })),
      tool_choice: "auto",
      max_tokens: req.settings.maxOutputTokens,
    };
    let response: Response;
    try {
      response = await fetch(new URL("chat/completions", this.config.baseUrl.endsWith("/") ? this.config.baseUrl : `${this.config.baseUrl}/`), {
        method: "POST", headers: { "content-type": "application/json", ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}) }, body: JSON.stringify(body), signal: req.signal,
      });
    } catch (error: unknown) {
      if (req.signal.aborted) throw new EngineAbortedError();
      throw new EngineError(error instanceof Error ? error.message : "OpenAI-compatible request failed", "PROVIDER_TRANSPORT", true);
    }
    const raw = await response.text();
    if (!response.ok) {
      const message = providerErrorMessage(raw, "OpenAI-compatible provider rejected the request");
      // R16: a prompt that does not fit the window is final (never retried) and stops the turn with a stable code
      if (isContextWindowError(response.status, message)) throw new EngineError(message, CONTEXT_WINDOW_EXCEEDED, false, response.status);
      throw new EngineError(message, "PROVIDER_ERROR", response.status === 429 || response.status >= 500, response.status);
    }
    let parsed: OpenAIResponse;
    try { parsed = JSON.parse(raw) as OpenAIResponse; } catch { throw new EngineError("Provider returned invalid JSON", "PROVIDER_RESPONSE", false, response.status); }
    const choice = parsed.choices?.[0];
    const calls = choice?.message?.tool_calls ?? [];
    // Models that think (qwen3, qwen3.5, gemma4 on Ollama) can put the whole reply in `reasoning` and leave `content` empty. Read only as
    // `content`, the run would end "completed" with nothing to show, so with no tool call the reasoning is the reply.
    const content = choice?.message?.content ?? "";
    const reasoning = choice?.message?.reasoning ?? choice?.message?.reasoning_content ?? "";
    const text = content.trim().length > 0 || calls.length > 0 ? content : reasoning;
    return {
      text,
      ...(content.trim().length > 0 && reasoning.trim().length > 0 ? { thinkingSummary: reasoning.slice(0, 2000) } : {}),
      toolCalls: calls.map((call, index) => {
        let input: unknown = {};
        try { input = JSON.parse(call.function?.arguments ?? "{}"); } catch { /* gateway will return INVALID_INPUT */ }
        return { id: call.id ?? `call_${String(index)}`, name: names.decode(call.function?.name ?? ""), input };
      }),
      stopReason: calls.length > 0 ? "tool_use" : choice?.finish_reason === "length" ? "max_tokens" : "end_turn",
      usage: { inputTokens: parsed.usage?.prompt_tokens ?? 0, outputTokens: parsed.usage?.completion_tokens ?? 0 },
      modelIdUsed: req.modelId,
      capture: { request: body, response: parsed },
    };
  }
}
