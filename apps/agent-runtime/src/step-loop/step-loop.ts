import { idempotencyKeyOf, type ClaimBundle, type ToolResultContent, type TranscriptEntry } from "@nexus/contracts";
import { promptGuard } from "@nexus/domain/conversations/context";
import type { ExecutionGateway, GatewayError } from "../gateway-client/client.js";
import { imageBudget, transcriptChars } from "../engine/images.js";
import { EngineAbortedError, EngineError, type EngineResult, type ReasoningEngine } from "../engine/port.js";
import { redactCapture } from "./capture.js";
import { RepeatGuard } from "./repeat-guard.js";
import { suspensionOf, unansweredToolCalls, type SuspendReason } from "./suspension.js";

export interface StepLoopOptions {
  readonly bundle: ClaimBundle;
  readonly gateway: ExecutionGateway;
  readonly engine: ReasoningEngine;
  /** Signal from Redis control-channel or worker shutdown. */
  readonly control: AbortSignal;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** What a finished call came back with, for spotting repeats: its status and text (an image counts as one marker, not its bytes). */
const outcomeOf = (response: Awaited<ReturnType<ExecutionGateway["callTool"]>>): string =>
  `${response.status}:${toolContent(response).content.map((c) => (c.type === "text" ? c.text : "[image]")).join("\n")}`;

const retryDelay = (attempt: number): number => Math.min(5_000, 1_000 * 2 ** (attempt - 1));
const toolContent = (response: Awaited<ReturnType<ExecutionGateway["callTool"]>>): { content: ToolResultContent; isError?: boolean } => {
  switch (response.status) {
    case "succeeded": return { content: response.result.content };
    case "failed": return { content: [{ type: "text", text: `${response.error.code}: ${response.error.message}` }], isError: true };
    case "denied": return { content: [{ type: "text", text: `DENIED: ${response.reason}` }], isError: true };
    case "cancelled": return { content: [{ type: "text", text: "CANCELLED" }], isError: true };
    case "pending_approval": return { content: [{ type: "text", text: "PENDING_APPROVAL" }], isError: true };
    case "held": return { content: [{ type: "text", text: `HELD: ${response.reason}` }], isError: true };
  }
};

/**
 * NEXUS-owned durable reasoning loop (T110). It has no database/adapters access: each tool request goes through
 * the gateway, and every provider response plus tool outcome is checkpointed before the next model request.
 */
export class StepLoop {
  private transcript: TranscriptEntry[];
  private version: number;
  /** Spec 003 (R9): tokens-per-char observed on the previous step of this run; calibrates the next window guard. */
  private observedTokensPerChar: number | undefined;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Spec 004 (FR-048): the outcome of the last tool call of this run (including calls replayed after a resume). */
  /** Spec 004 (R14): the tools offered now; `tools.find` appends to it and the next model request sees them. */
  private tools: ClaimBundle["tools"];
  private lastOutcome: "succeeded" | "failed" | "denied" | null = null;
  private readonly repeatGuard = new RepeatGuard();

  constructor(private readonly options: StepLoopOptions) {
    this.transcript = [...options.bundle.transcript];
    this.tools = [...options.bundle.tools];
    this.version = options.bundle.execution.transcriptVersion;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async run(): Promise<void> {
    const { bundle, gateway } = this.options;
    try {
      // A `continue` job resumes mid-step: calls the previous runner left unresolved (approval decided, hold ended)
      // are replayed by idempotency key and answered with what the gateway stored — nothing runs twice.
      if (await this.resolveUnansweredToolCalls()) return;
      for (let index = bundle.execution.nextStepIndex; ; index += 1) {
        const heartbeat = await gateway.heartbeat(this.options.control);
        if (heartbeat.controls.cancel || this.options.control.aborted) { await this.cancel(); return; }
        if (heartbeat.controls.pause) { await this.suspend("paused"); return; }
        if (heartbeat.limits.stepsLeft <= 0 || heartbeat.limits.secondsLeft <= 0 || heartbeat.limits.spendLeftUsd !== undefined && heartbeat.limits.spendLeftUsd !== null && heartbeat.limits.spendLeftUsd <= 0) {
          await this.fail("LIMIT_REACHED", "The execution limit was reached"); return;
        }

        // Spec 003 (runtime-gateway §5): owner messages that arrived while this reply worked are taken at the step boundary, after the
        // previous step's tool results are in the transcript, so the order is assistant(tool_calls) → tool(results) → user(injected).
        if (bundle.execution.conversation?.kind === "reply" && (heartbeat.inbox?.pending ?? 0) > 0 && (await this.takeInbox(index))) return;

        // Spec 003 (R9): never send a request that would not fit a window the platform only probed or assumed (Ollama truncates silently).
        const promptChars = bundle.execution.conversation ? this.promptChars() : undefined;
        if (promptChars !== undefined && (await this.windowBlocked(promptChars))) return;

        const stepId = await gateway.startStep(index, bundle.model.modelId);
        const result = await this.requestWithRetries(stepId);
        if (!result) return; // requestWithRetries finished terminally
        if (promptChars !== undefined && promptChars > 0 && result.usage.inputTokens > 0) this.observedTokensPerChar = result.usage.inputTokens / promptChars;
        await gateway.completeStep(stepId, {
          stopReason: result.stopReason,
          modelIdUsed: result.modelIdUsed,
          usage: result.usage,
          ...(promptChars !== undefined ? { promptChars } : {}),
          ...(result.refusal ? { refusal: result.refusal } : {}),
          ...(bundle.model.captureEnabled ? { capture: redactCapture(result, bundle.model.apiKey) } : {}),
        });

        const assistant: TranscriptEntry = {
          role: "assistant",
          content: [
            ...(result.text ? [{ type: "text" as const, text: result.text }] : []),
            ...result.toolCalls.map((call) => ({ type: "tool_call" as const, id: call.id, name: call.name, input: call.input })),
            ...(result.opaque ?? []),
          ],
        };
        await this.append([assistant]);
        if (result.text) await gateway.sendEvents([{ type: "agent.message", payload: { text: result.text } }]);

        // Spec 004: about to end after a failed or denied last action → ask for the platform's one reminder (it decides; it is idempotent)
        if (result.stopReason === "end_turn" && bundle.agent.reminders === true && (this.lastOutcome === "failed" || this.lastOutcome === "denied")) {
          const reminder = await gateway.requestReminder({ expectedVersion: this.version, stepIndex: index }, this.options.control);
          if (reminder.sent) {
            this.transcript.push(reminder.entry);
            this.version = reminder.version;
            continue; // the next model request carries the note (heartbeat and step limits are checked as usual)
          }
        }
        if (result.stopReason === "end_turn" || result.stopReason === "max_tokens" || result.stopReason === "refusal") {
          await gateway.finish({ outcome: "completed", result: result.text }); return;
        }
        if (result.stopReason === "pause_turn") { await this.suspend("paused"); return; }
        if (result.toolCalls.length === 0) { await this.fail("PROVIDER_ERROR", "The model requested tool use without a tool call"); return; }

        await gateway.sendEvents([{ type: "execution.activity_changed", payload: { activity: "requesting_tool" } }]);
        if (await this.runToolCalls(stepId, result.toolCalls)) return;
      }
    } catch (error: unknown) {
      if (error instanceof EngineAbortedError || this.options.control.aborted) { await this.cancel(); return; }
      const gatewayError = error as Partial<GatewayError>;
      if (gatewayError.code === "LIMIT_REACHED") return;
      await this.fail(gatewayError.code ?? "RUNTIME_ERROR", error instanceof Error ? error.message : "Unknown runtime failure");
    }
  }

  /**
   * Sends every call of one model turn to the gateway concurrently. Returns true when the run suspended (a call needs
   * approval or is held): the results are NOT appended then, because the transcript must stay "assistant turn with
   * unanswered calls" for the `continue` job to replay them.
   */
  private async runToolCalls(stepId: string, calls: ReadonlyArray<{ id: string; name: string; input: unknown }>): Promise<boolean> {
    const { bundle, gateway } = this.options;
    const responses = await Promise.all(calls.map((call) => gateway.callTool({
      idempotencyKey: idempotencyKeyOf(bundle.execution.id, call.id), stepId, toolCallId: call.id, toolKey: call.name, input: call.input,
    }, this.options.control)));
    const suspended = suspensionOf(responses.map((response) => response.status));
    if (suspended) { await this.suspend(suspended); return true; }
    this.noteOutcome(responses);
    this.offerAdded(responses);
    await this.append([{ role: "tool", content: responses.map((response, i) => ({
      type: "tool_result" as const,
      toolCallId: calls[i]?.id ?? "unknown",
      ...toolContent(response),
    })) }]);
    return this.guardRepeats(calls, responses);
  }

  /**
   * A model stuck asking for the same thing and getting the same answer: at the 3rd identical step it is told so (a user note after the
   * results; the runtime may not emit warning events), at the 6th the run ends failed with a clear error instead of burning steps until a limit.
   * Returns true when the run ended.
   */
  private async guardRepeats(calls: ReadonlyArray<{ id: string; name: string; input: unknown }>, responses: Awaited<ReturnType<ExecutionGateway["callTool"]>>[]): Promise<boolean> {
    const verdict = this.repeatGuard.record(calls.map((call, i) => ({ toolKey: call.name, input: call.input, outcome: responses[i] ? outcomeOf(responses[i]) : "" })));
    if (verdict === "stop") {
      await this.fail("REPEATED_CALLS", "The agent kept asking for the same thing and getting the same answer, so the run was stopped. Check what blocks it (a page that did not load, a missing permission) and try again.");
      return true;
    }
    if (verdict === "nudge") {
      await this.append([{ role: "user", content: [{ type: "text", text: "Platform note: you asked for the same thing 3 times in a row and got the same answer each time. It will not change. Try something different, or finish and tell the owner what is stopping you." }] }]);
    }
    return false;
  }

  /** Size of what the next request carries: system + tool manifest + transcript. */
  private promptChars(): number {
    const { bundle } = this.options;
    return bundle.agent.instructions.length + JSON.stringify(this.tools).length + transcriptChars(this.transcript, { native: bundle.model.supportsVision === true, maxImages: imageBudget(bundle.model.contextWindow) });
  }

  /** Returns true (after finishing the turn failed) when the guard blocks the request. */
  private async windowBlocked(promptChars: number): Promise<boolean> {
    const { model } = this.options.bundle;
    const guard = promptGuard({
      promptChars,
      tokensPerChar: this.observedTokensPerChar ?? model.tokensPerChar ?? null,
      windowTokens: model.contextWindow ?? null,
      windowSource: model.contextWindowSource ?? null,
    });
    if (!guard.blocked) return false;
    await this.options.gateway.finish({
      outcome: "failed",
      error: { code: "CONTEXT_WINDOW_EXCEEDED", message: "The conversation no longer fits the model's context window", details: { estimateTokens: guard.estimateTokens } },
    });
    return true;
  }

  /** Returns true when the loop must stop (the turn was stopped, or the transcript diverged). */
  private async takeInbox(stepIndex: number): Promise<boolean> {
    try {
      const delivered = await this.options.gateway.deliverInbox({ expectedVersion: this.version, stepIndex });
      this.version = delivered.version;
      this.transcript.push(...delivered.entries);
      return false;
    } catch (error: unknown) {
      const e = error as Partial<GatewayError>;
      // two writers on one transcript cannot happen under the runner lease: fail loudly instead of guessing
      if (e.code === "VERSION_CONFLICT") { await this.fail("RUNTIME_ERROR", "The transcript changed underneath the runtime"); return true; }
      // the turn is being stopped between the heartbeat and now: end as cancelled, like any cancel
      if (e.code === "INVALID_TRANSITION") { await this.cancel(); return true; }
      throw error;
    }
  }

  private async resolveUnansweredToolCalls(): Promise<boolean> {
    const calls = unansweredToolCalls(this.transcript);
    if (calls.length === 0) return false;
    const stepId = this.options.bundle.execution.lastStepId;
    if (!stepId) { await this.fail("RUNTIME_ERROR", "Cannot resume: the execution has unanswered tool calls but no recorded step"); return true; }
    return this.runToolCalls(stepId, calls);
  }

  private async requestWithRetries(stepId: string): Promise<EngineResult | undefined> {
    const { bundle, engine, gateway } = this.options;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await engine.step({ modelId: bundle.model.modelId, system: bundle.agent.instructions, messages: this.transcript, tools: this.tools, settings: bundle.model.settings, imageMode: bundle.model.supportsVision === true ? "native" : "placeholder", maxImages: imageBudget(bundle.model.contextWindow), signal: this.options.control });
      } catch (error: unknown) {
        if (error instanceof EngineAbortedError || this.options.control.aborted) throw error;
        const e = error instanceof EngineError ? error : new EngineError(error instanceof Error ? error.message : "Provider failed", "PROVIDER_ERROR", false);
        if (!e.retryable || attempt >= 3) {
          await this.fail(e.code, e.message, bundle.model.providerKind);
          return undefined;
        }
        const retry = attempt + 1;
        const delayMs = retryDelay(retry);
        await gateway.reportRetry(stepId, { attempt: retry, delayMs, error: { code: e.code, message: e.message, ...(e.status ? { status: e.status } : {}) } });
        await this.sleep(delayMs);
      }
    }
  }

  /** Tools a `tools.find` call added are offered from the next model request (deduplicated by key). */
  private offerAdded(responses: ReadonlyArray<{ status: string; addedTools?: ClaimBundle["tools"] | undefined }>): void {
    for (const r of responses) {
      if (r.status !== "succeeded" || !r.addedTools) continue;
      for (const t of r.addedTools) if (!this.tools.some((x) => x.key === t.key)) this.tools.push(t);
    }
  }

  /** Remembers how the last call of a batch ended (spec 004): only a failed or denied last call can lead to the platform's reminder. */
  private noteOutcome(responses: ReadonlyArray<{ status: string }>): void {
    const last = responses[responses.length - 1]?.status;
    this.lastOutcome = last === "succeeded" || last === "failed" || last === "denied" ? last : this.lastOutcome;
  }

  private async append(entries: TranscriptEntry[]): Promise<void> {
    this.version = await this.options.gateway.appendTranscript(this.version, entries);
    this.transcript.push(...entries);
  }

  private async cancel(): Promise<void> { await this.options.gateway.finish({ outcome: "cancelled" }); }
  private async suspend(reason: SuspendReason): Promise<void> { await this.options.gateway.finish({ outcome: "suspended", reason }); }
  private async fail(code: string, message: string, provider?: string): Promise<void> {
    await this.options.gateway.finish({ outcome: "failed", error: { code, message, ...(provider ? { provider } : {}) } });
  }
}
