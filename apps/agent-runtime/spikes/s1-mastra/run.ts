/**
 * Spike S1 (research R21): can Mastra act as a *client-tool-mode* reasoning engine behind NEXUS' ReasoningEngine port?
 * Runs against a LOCAL OpenAI-compatible endpoint (Ollama) so no paid key is needed.
 *
 *   MODEL=qwen2.5:3b OLLAMA_URL=http://127.0.0.1:11434/v1 pnpm tsx spikes/s1-mastra/run.ts
 *
 * Checks (each prints PASS/FAIL/SKIP with evidence):
 *  1 client-executed tools   tool without `execute` => model emits tool call, Mastra does NOT run it
 *  2 loop continuation       NEXUS feeds the tool result back and gets a final answer
 *  3 abort                   aborting mid-request stops it quickly
 *  4 per-step usage          token usage is reported per step
 *  5 raw capture             raw request body is observable for redacted capture (FR-054)
 *  6 refusal stop reason     (needs Anthropic) SKIP
 *  7 Anthropic options       (needs Anthropic) SKIP
 */
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";

const MODEL = process.env["MODEL"] ?? "qwen2.5:3b";
const URL_ = process.env["OLLAMA_URL"] ?? "http://127.0.0.1:11434/v1";

type Verdict = "PASS" | "FAIL" | "SKIP";
const results: Array<{ check: string; verdict: Verdict; evidence: string }> = [];
const record = (check: string, verdict: Verdict, evidence: string): void => {
  results.push({ check, verdict, evidence });
  console.warn(`[${verdict}] ${check}: ${evidence}`);
};

// A CLIENT tool: no `execute`. Mastra must hand the call back instead of running it.
const calculator = createTool({
  id: "calculator_evaluate",
  description: "Evaluate an arithmetic expression, e.g. 0.17 * 2340. Always use this for arithmetic.",
  inputSchema: z.object({ expression: z.string() }),
});

const agent = new Agent({
  id: "s1-agent",
  name: "s1-agent",
  instructions: "You are a precise assistant. Use the calculator_evaluate tool for any arithmetic. Be brief.",
  model: { providerId: "ollama", modelId: MODEL, url: URL_, apiKey: "ollama" },
});

async function main(): Promise<void> {
  // 1 + 4 + 5: first turn
  const bodies: unknown[] = [];
  let stepUsage: unknown;
  const first = await agent.generate("What is 17% of 2340? Use the tool.", {
    clientTools: { calculator_evaluate: calculator },
    maxSteps: 1,
    onStepFinish: (step: Record<string, unknown>) => {
      stepUsage = step["usage"];
      bodies.push((step["request"] as { body?: unknown } | undefined)?.body);
    },
  });
  const calls = (first as unknown as { toolCalls?: Array<{ payload?: { toolName?: string; args?: unknown }; toolName?: string; args?: unknown }> }).toolCalls ?? [];
  const call = calls[0];
  const toolName = call?.payload?.toolName ?? call?.toolName;
  const args = call?.payload?.args ?? call?.args;
  if (toolName === "calculator_evaluate") record("1 client-executed tools", "PASS", `tool call surfaced to caller, not executed: ${JSON.stringify(args)} finishReason=${String((first as { finishReason?: string }).finishReason)}`);
  else record("1 client-executed tools", "FAIL", `no tool call. text=${JSON.stringify((first as { text?: string }).text)} calls=${JSON.stringify(calls)}`);

  const usage = (first as { usage?: unknown }).usage ?? stepUsage;
  record("4 per-step usage", usage ? "PASS" : "FAIL", JSON.stringify(usage));
  record("5 raw capture", bodies.some((b) => b !== undefined) ? "PASS" : "FAIL", `request body observable in onStepFinish: ${String(bodies.some((b) => b !== undefined))}`);

  // 2: feed the result back (NEXUS-owned loop): assistant tool-call + tool result, then ask again
  if (toolName) {
    const toolCallId = (call as { payload?: { toolCallId?: string }; toolCallId?: string }).payload?.toolCallId ?? (call as { toolCallId?: string }).toolCallId ?? "call_1";
    const second = await agent.generate(
      [
        { role: "user", content: "What is 17% of 2340? Use the tool." },
        { role: "assistant", content: [{ type: "tool-call", toolCallId, toolName: "calculator_evaluate", input: args }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId, toolName: "calculator_evaluate", output: { type: "text", value: "397.8" } }] },
      ] as never,
      { clientTools: { calculator_evaluate: calculator }, maxSteps: 1 },
    );
    const text = (second as { text?: string }).text ?? "";
    record("2 loop continuation", /397/.test(text) ? "PASS" : "FAIL", `final text: ${JSON.stringify(text)}`);
  } else {
    record("2 loop continuation", "SKIP", "depends on check 1");
  }

  // 3: abort mid-request. Mastra may resolve with a partial result instead of throwing; both count as stopped.
  const ctrl = new AbortController();
  const t0 = performance.now();
  const ABORT_AT_MS = 300;
  setTimeout(() => { ctrl.abort(); }, ABORT_AT_MS);
  let outcome = "threw";
  let finishReason = "n/a";
  let chars = 0;
  try {
    const r = await agent.generate("Write a very long story about a dragon, at least 2000 words.", { abortSignal: ctrl.signal, maxSteps: 1 });
    outcome = "resolved-partial";
    finishReason = String((r as { finishReason?: string }).finishReason);
    chars = ((r as { text?: string }).text ?? "").length;
  } catch {
    /* thrown abort is fine */
  }
  const stoppedAfterAbortMs = performance.now() - t0 - ABORT_AT_MS;
  // A full 2000-word story is > 8000 chars; a 3B model at CPU/GPU speed cannot produce that in < 1 s.
  const stopped = stoppedAfterAbortMs <= 1000 && chars < 4000;
  record("3 abort", stopped ? "PASS" : "FAIL", `${outcome}; stopped ${stoppedAfterAbortMs.toFixed(0)} ms after abort (budget 1000 ms); finishReason=${finishReason}; partial chars=${String(chars)}`);

  record("6 refusal stop reason", "SKIP", "needs a hosted model that emits refusals; not available in local-only mode");
  record("7 Anthropic options (adaptive thinking, effort, fallbacks)", "SKIP", "Anthropic is optional/off by default; verify when a key is supplied");

  const failed = results.filter((r) => r.verdict === "FAIL");
  console.warn(JSON.stringify({ model: MODEL, results, failed: failed.length }, null, 2));
  process.exitCode = failed.length > 0 ? 1 : 0;
}

main().catch((e: unknown) => {
  console.error("spike crashed:", e);
  process.exit(2);
});
