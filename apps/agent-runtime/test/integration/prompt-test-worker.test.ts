import type { PromptTestBundle, PromptTestResultRequest } from "@nexus/contracts";
import { describe, expect, it, vi } from "vitest";
import { EngineAbortedError, EngineError, type EngineRequest, type EngineResult } from "../../src/engine/port.js";
import { runPromptTest } from "../../src/worker/prompt-test-worker.js";

const bundle: PromptTestBundle = {
  testId: "0190a0a0-0000-7000-8000-000000000001",
  testToken: "t".repeat(32),
  model: { providerKind: "scripted", modelId: "scripted-1", settings: {} as never },
  system: "SYSTEM TEXT",
  tools: [{ key: "clock.now", description: "d", inputSchema: { type: "object" }, kind: "global" }],
  transcript: [{ role: "user", content: [{ type: "text", text: "hello" }] }],
  timeoutMs: 60000,
};

const result = (over: Partial<EngineResult> = {}): EngineResult => ({ text: "answer", toolCalls: [], stopReason: "end_turn", usage: { inputTokens: 12, outputTokens: 3 }, modelIdUsed: "scripted-1", ...over });

describe("prompt test worker (FR-021)", () => {
  it("calls engine.step exactly once with the bundle's system, tools and the single user entry, then posts the result", async () => {
    const step = vi.fn<(req: EngineRequest) => Promise<ReturnType<typeof result>>>(() => Promise.resolve(result({ toolCalls: [{ id: "c1", name: "clock.now", input: { timezone: "UTC" } }] })));
    const posted: PromptTestResultRequest[] = [];
    await runPromptTest(bundle, { step }, (b) => { posted.push(b); return Promise.resolve(); });
    expect(step).toHaveBeenCalledTimes(1);
    const req = step.mock.calls[0]?.[0] as EngineRequest;
    expect(req.system).toBe("SYSTEM TEXT");
    expect(req.tools.map((t) => t.key)).toEqual(["clock.now"]);
    expect(req.messages).toEqual(bundle.transcript);
    expect(req.modelId).toBe("scripted-1");
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ outcome: "done", text: "answer", toolCalls: [{ name: "clock.now", input: { timezone: "UTC" } }], usage: { inputTokens: 12, outputTokens: 3 } });
    expect((posted[0] as { durationMs: number }).durationMs).toBeGreaterThanOrEqual(0);
  });

  it("a step exceeding its time limit posts failed TIMEOUT", async () => {
    const step = (req: EngineRequest): Promise<EngineResult> => new Promise((_, reject) => { req.signal.addEventListener("abort", () => { reject(new EngineAbortedError()); }); });
    const posted: PromptTestResultRequest[] = [];
    await runPromptTest(bundle, { step }, (b) => { posted.push(b); return Promise.resolve(); }, 40);
    expect(posted).toEqual([{ outcome: "failed", error: { code: "TIMEOUT", message: expect.any(String) as string } }]);
  });

  it("a model error is reported as failed with its code", async () => {
    const step = (): Promise<EngineResult> => Promise.reject(new EngineError("provider said no", "PROVIDER_ERROR", false, 500));
    const posted: PromptTestResultRequest[] = [];
    await runPromptTest(bundle, { step }, (b) => { posted.push(b); return Promise.resolve(); });
    expect(posted[0]).toMatchObject({ outcome: "failed", error: { code: "PROVIDER_ERROR" } });
  });

  it("never calls a gateway: the module only knows how to post a result", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/worker/prompt-test-worker.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/callTool|pollToolCall|forExecution/);
  });
});
