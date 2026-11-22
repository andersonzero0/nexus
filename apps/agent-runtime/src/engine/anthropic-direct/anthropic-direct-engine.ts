import Anthropic from "@anthropic-ai/sdk";
import { CONTEXT_WINDOW_EXCEEDED, EngineAbortedError, EngineError, type EngineRequest, type EngineResult, isContextWindowError, type ReasoningEngine, ToolNameMap } from "../port.js";
import { mapTranscriptToAnthropic } from "./map-transcript.js";

/** Direct SDK fallback (ADR-0002). SDK retries are disabled; StepLoop owns all retry accounting. */
export class AnthropicDirectEngine implements ReasoningEngine {
  readonly kind = "anthropic-direct";
  constructor(private readonly apiKey: string, private readonly baseURL?: string) {}

  async step(req: EngineRequest): Promise<EngineResult> {
    const map = new ToolNameMap(req.tools);
    const client = new Anthropic({ apiKey: this.apiKey, ...(this.baseURL ? { baseURL: this.baseURL } : {}), maxRetries: 0 });
    // The SDK's content types include server-only blocks. The boundary is still narrowed below before it reaches NEXUS.
    const params = {
      model: req.modelId, max_tokens: req.settings.maxOutputTokens, system: req.system,
      messages: mapTranscriptToAnthropic(req.messages) as never,
      tools: req.tools.map((tool) => ({ name: ToolNameMap.encode(tool.key), description: tool.description, input_schema: tool.inputSchema })) as never,
      tool_choice: { type: "auto" as const },
    };
    let message: { content: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>; stop_reason?: string | null; usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number } };
    try {
      message = await client.messages.create(params, { signal: req.signal }) as typeof message;
    } catch (error: unknown) {
      if (req.signal.aborted) throw new EngineAbortedError();
      const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;
      const message = error instanceof Error ? error.message : "Anthropic request failed";
      if (isContextWindowError(status, message)) throw new EngineError(message, CONTEXT_WINDOW_EXCEEDED, false, status);
      throw new EngineError(message, "PROVIDER_ERROR", status === 429 || (status !== undefined && status >= 500), status);
    }
    const toolCalls = message.content.filter((block) => block.type === "tool_use").map((block, index) => ({ id: block.id ?? `call_${String(index)}`, name: map.decode(block.name ?? ""), input: block.input ?? {} }));
    const text = message.content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("");
    return {
      text, toolCalls, stopReason: toolCalls.length > 0 ? "tool_use" : message.stop_reason === "max_tokens" ? "max_tokens" : message.stop_reason === "refusal" ? "refusal" : "end_turn",
      usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens, ...(message.usage.cache_read_input_tokens ? { cacheReadTokens: message.usage.cache_read_input_tokens } : {}) },
      modelIdUsed: req.modelId, capture: { request: params, response: message },
    };
  }
}
