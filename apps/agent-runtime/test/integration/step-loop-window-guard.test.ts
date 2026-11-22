import type { ClaimBundle, FinishRequest, StepCompletion } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import type { EngineResult, ReasoningEngine } from "../../src/engine/port.js";
import type { ExecutionGateway } from "../../src/gateway-client/client.js";
import { StepLoop } from "../../src/step-loop/step-loop.js";

// Research R9 / runtime-gateway §5: the runtime refuses to send a request that would not fit a probed or assumed window.

class CountingEngine implements ReasoningEngine {
  readonly kind = "counting";
  calls = 0;
  constructor(private readonly inputTokens = 100) {}
  step(): Promise<EngineResult> {
    this.calls += 1;
    return Promise.resolve({ text: "ok", toolCalls: [], stopReason: "end_turn", usage: { inputTokens: this.inputTokens, outputTokens: 1 }, modelIdUsed: "m" });
  }
}

interface Recorded { finish: FinishRequest[]; completions: StepCompletion[] }
function fakeGateway(rec: Recorded, extra: Record<string, unknown> = {}): ExecutionGateway {
  return {
    heartbeat: (): Promise<unknown> => Promise.resolve({ controls: { cancel: false, pause: false }, limits: { stepsLeft: 10, secondsLeft: 100, spendLeftUsd: null }, inbox: { pending: 0 } }),
    startStep: () => Promise.resolve("step-1"),
    completeStep: (_id: string, c: StepCompletion) => { rec.completions.push(c); return Promise.resolve({}); },
    appendTranscript: (v: number) => Promise.resolve(v + 1),
    sendEvents: () => Promise.resolve(),
    reportRetry: () => Promise.resolve(),
    finish: (r: FinishRequest) => { rec.finish.push(r); return Promise.resolve(); },
    ...extra,
  } as unknown as ExecutionGateway;
}

const failedWith = (error: Record<string, unknown>): unknown => ({ outcome: "failed", error: expect.objectContaining(error) as unknown });
const WINDOW = 4_096; // limit = floor(0.90 × 4096) = 3686
const bundleOf = (over: { chars: number; source: "provider" | "runtime_probe" | "assumed_default" | null; window?: number | null; tokensPerChar?: number | null; conversation?: boolean }): ClaimBundle => ({
  execution: { id: "e1", transcriptVersion: 1, nextStepIndex: 0, lastStepId: null, ...(over.conversation === false ? {} : { conversation: { id: "c1", turnNumber: 1, kind: "reply" } }) },
  agent: { instructions: "" },
  model: {
    modelId: "m", providerKind: "openai_compatible", settings: {}, captureEnabled: false,
    contextWindow: over.window === undefined ? WINDOW : over.window, contextWindowSource: over.source, ...(over.tokensPerChar !== undefined ? { tokensPerChar: over.tokensPerChar } : {}),
  },
  tools: [],
  // JSON length of this transcript is exactly `chars` + framing; the test sizes it from the real serialisation
  transcript: [{ role: "user", content: [{ type: "text", text: "x".repeat(over.chars) }] }],
}) as unknown as ClaimBundle;

const framing = JSON.stringify([{ role: "user", content: [{ type: "text", text: "" }] }]).length + JSON.stringify([]).length; // transcript + tool manifest
async function run(bundle: ClaimBundle, engine = new CountingEngine()): Promise<{ rec: Recorded; engine: CountingEngine }> {
  const rec: Recorded = { finish: [], completions: [] };
  await new StepLoop({ bundle, gateway: fakeGateway(rec), engine, control: new AbortController().signal }).run();
  return { rec, engine };
}
// chars such that ceil(total / 3) is exactly `tokens`
const charsFor = (tokens: number, perToken = 3): number => tokens * perToken - framing;

describe("StepLoop window guard (R9)", () => {
  for (const source of ["assumed_default", "runtime_probe"] as const) {
    it(`never calls the engine when the estimate reaches 90 % of a ${source} window`, async () => {
      const { rec, engine } = await run(bundleOf({ chars: charsFor(3_686), source }));
      expect(engine.calls).toBe(0);
      expect(rec.finish).toEqual([failedWith({ code: "CONTEXT_WINDOW_EXCEEDED", details: { estimateTokens: 3_686 } })]);
    });
    it(`sends the request one token below the limit (${source})`, async () => {
      const { rec, engine } = await run(bundleOf({ chars: charsFor(3_685), source }));
      expect(engine.calls).toBe(1);
      expect(rec.finish[0]).toMatchObject({ outcome: "completed" });
    });
  }

  it("uses the claimed tokens-per-char calibration", async () => {
    // 0.25 tokens per char: 3,686 tokens ⇔ 14,744 chars
    const blocked = await run(bundleOf({ chars: 14_744 - framing, source: "assumed_default", tokensPerChar: 0.25 }));
    expect(blocked.engine.calls).toBe(0);
    const sent = await run(bundleOf({ chars: 14_740 - framing, source: "assumed_default", tokensPerChar: 0.25 }));
    expect(sent.engine.calls).toBe(1);
  });

  it("uses the ratio observed on the previous step for the next one", async () => {
    // step 1: 3,000 chars, provider reports 3,000 input tokens → ratio 1; the tool-less loop ends, so drive two steps with a tool call
    const rec: Recorded = { finish: [], completions: [] };
    let calls = 0;
    const engine: ReasoningEngine = {
      kind: "two-step",
      step: () => { calls += 1; return Promise.resolve(calls === 1
        ? { text: "t".repeat(1_000), toolCalls: [{ id: "tc1", name: "clock.now", input: {} }], stopReason: "tool_use", usage: { inputTokens: 1_000, outputTokens: 1 }, modelIdUsed: "m" }
        : { text: "done", toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 1, outputTokens: 1 }, modelIdUsed: "m" }); },
    };
    const gateway = fakeGateway(rec, { callTool: () => Promise.resolve({ status: "succeeded", result: { content: [{ type: "text", text: "u".repeat(3_000) }] } }) });
    // first request: ~1,000 chars → estimate ~334 (1/3); provider says 1,000 tokens for ~1,000 chars → ratio ≈ 1 → second request (≥ 2,000 chars) estimates > 3,686
    const bundle = bundleOf({ chars: 1_000 - framing, source: "assumed_default" });
    await new StepLoop({ bundle, gateway, engine, control: new AbortController().signal }).run();
    expect(calls).toBe(1);
    expect(rec.finish).toEqual([failedWith({ code: "CONTEXT_WINDOW_EXCEEDED" })]);
  });

  it("reports promptChars on every turn step", async () => {
    const { rec } = await run(bundleOf({ chars: 100, source: "provider" }));
    expect(rec.completions[0]?.promptChars).toBeGreaterThan(100);
  });

  it("does not guard a provider-reported or unknown window (the provider rejects)", async () => {
    expect((await run(bundleOf({ chars: charsFor(50_000), source: "provider" }))).engine.calls).toBe(1);
    expect((await run(bundleOf({ chars: charsFor(50_000), source: null, window: null }))).engine.calls).toBe(1);
  });

  it("does not guard a task bundle (no conversation)", async () => {
    const { rec, engine } = await run(bundleOf({ chars: charsFor(50_000), source: "assumed_default", conversation: false }));
    expect(engine.calls).toBe(1);
    expect(rec.completions[0]?.promptChars).toBeUndefined();
  });
});
