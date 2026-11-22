import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { CONTEXT_WINDOW_EXCEEDED, EngineAbortedError, EngineError, type EngineRequest, type EngineResult, isContextWindowError, type ReasoningEngine, ToolNameMap } from "../port.js";
import { mapTranscriptToMastra } from "./map-transcript.js";

/** Narrow Mastra integration: no storage, memory, workflow, or server tools; calls are returned to NEXUS. */
export class MastraEngine implements ReasoningEngine {
  readonly kind = "mastra";
  constructor(private readonly config: { readonly providerId: "anthropic" | "openai" | "ollama"; readonly apiKey?: string; readonly baseUrl?: string }) {}

  async step(req: EngineRequest): Promise<EngineResult> {
    const names = new ToolNameMap(req.tools);
    const clientTools = Object.fromEntries(req.tools.map((tool) => [ToolNameMap.encode(tool.key), createTool({ id: ToolNameMap.encode(tool.key), description: tool.description, inputSchema: z.fromJSONSchema(tool.inputSchema) })]));
    const agent = new Agent({ id: "nexus-step", name: "nexus-step", instructions: req.system, model: { providerId: this.config.providerId, modelId: req.modelId, ...(this.config.baseUrl ? { url: this.config.baseUrl } : {}), ...(this.config.apiKey ? { apiKey: this.config.apiKey } : {}) } });
    let response: { text?: string; toolCalls?: Array<{ payload?: { toolCallId?: string; toolName?: string; args?: unknown } }>; finishReason?: string; usage?: { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number }; steps?: unknown[] };
    try {
      response = await agent.generate(mapTranscriptToMastra(req.messages), { clientTools, maxSteps: 1, abortSignal: req.signal }) as typeof response;
    } catch (error: unknown) {
      if (req.signal.aborted) throw new EngineAbortedError();
      const message = error instanceof Error ? error.message : "Mastra request failed";
      const status = typeof error === "object" && error !== null && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : undefined;
      if (isContextWindowError(status, message)) throw new EngineError(message, CONTEXT_WINDOW_EXCEEDED, false, status);
      throw new EngineError(message, "PROVIDER_ERROR", true, status);
    }
    const calls = response.toolCalls ?? [];
    return {
      text: response.text ?? "",
      toolCalls: calls.map((call, index) => ({ id: call.payload?.toolCallId ?? `call_${String(index)}`, name: names.decode(call.payload?.toolName ?? ""), input: call.payload?.args ?? {} })),
      stopReason: calls.length > 0 ? "tool_use" : response.finishReason === "length" ? "max_tokens" : response.finishReason === "refusal" ? "refusal" : "end_turn",
      usage: { inputTokens: response.usage?.inputTokens ?? 0, outputTokens: response.usage?.outputTokens ?? 0, ...(response.usage?.cacheReadTokens ? { cacheReadTokens: response.usage.cacheReadTokens } : {}) },
      modelIdUsed: req.modelId, capture: { request: { model: req.modelId, provider: this.config.providerId }, response },
    };
  }
}
