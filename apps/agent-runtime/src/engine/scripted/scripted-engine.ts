import { ScriptedProvider, type Script } from "@nexus/testkit";
import { EngineAbortedError, EngineError, type EngineRequest, type EngineResult, type ReasoningEngine } from "../port.js";

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    const abort = (): void => {
      clearTimeout(timer);
      reject(new EngineAbortedError());
    };
    function done(): void {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

/** Deterministic, client-tool-only engine used by integration tests and local demos (T109). */
export class ScriptedEngine implements ReasoningEngine {
  readonly kind = "scripted";
  private readonly provider: ScriptedProvider;

  /**
   * `context` comes from the claim bundle for conversation turns (spec 003): `window` makes the engine emulate a provider that
   * rejects too-long prompts; `kind: "handoff"` returns the script's handoff text. Tasks pass nothing.
   */
  constructor(
    script: Script | ScriptedProvider,
    private readonly context: { readonly window?: number | null; readonly kind?: "reply" | "handoff" } = {},
  ) {
    this.provider = script instanceof ScriptedProvider ? script : new ScriptedProvider(script);
  }

  async step(req: EngineRequest): Promise<EngineResult> {
    if (req.signal.aborted) throw new EngineAbortedError();
    const turn = this.provider.nextTurn({
      transcript: req.messages,
      system: req.system,
      tools: req.tools.map((t) => t.key),
      ...(this.context.window !== undefined ? { window: this.context.window } : {}),
      ...(this.context.kind ? { kind: this.context.kind } : {}),
    });
    if (turn.delayMs) await wait(turn.delayMs, req.signal);
    if (turn.error) throw new EngineError(turn.error.message, turn.error.code, turn.error.retryable, turn.error.status);
    return {
      text: turn.text ?? "",
      toolCalls: turn.toolCalls.map((call) => ({ id: call.id ?? crypto.randomUUID(), name: call.name, input: call.input })),
      stopReason: turn.stopReason,
      usage: turn.usage,
      modelIdUsed: req.modelId,
      capture: { request: { provider: "scripted", model: req.modelId, system: req.system, tools: req.tools.map((t) => t.key) }, response: { turn: this.provider.script.name, text: turn.text, toolCalls: turn.toolCalls } },
    };
  }
}
