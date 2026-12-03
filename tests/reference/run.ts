import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConversation, sendMessage, waitForIdle, type TestApiClient } from "@nexus/testkit";
import { buildAgent, cleanup, connect, createProvider, newStack, readFixtureFiles, type Config, type Stack } from "./fixtures.ts";
import { judge } from "./judges.ts";
import { renderReport, writeReport, type ScenarioResult, type TaskResult } from "./report.ts";
import type { CallRecord, ReferenceTask, RunRecord, Verdict } from "./types.ts";

/**
 * `pnpm eval:reference --model qwen2.5:3b [--configs instructions-only,layered] [--repeat 3] [--tasks <glob>] [--timeout <seconds per run>] [--out dir]`
 * `pnpm eval:reference --selftest`
 * Runs the reference tasks against a LOCAL stack (control plane + runtime + Ollama) through the public REST API.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const LEGACY_LIMIT = 32 * 1024;

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}

export function loadTasks(glob?: string): ReferenceTask[] {
  const re = glob ? new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`) : /.*/;
  return readdirSync(join(HERE, "tasks")).filter((f) => f.endsWith(".json") && re.test(f.replace(/\.json$/, ""))).sort().map((f) => JSON.parse(readFileSync(join(HERE, "tasks", f), "utf8")) as ReferenceTask);
}

// ---- self-test: the judges fire exactly when they should ------------------------------------------------------------------

interface SelfCase { task: string; label: "good" | "bad"; run: RunRecord; expect: Verdict }

export function selftest(): { ok: boolean; lines: string[] } {
  const cases = JSON.parse(readFileSync(join(HERE, "selftest", "cases.json"), "utf8")) as SelfCase[];
  const tasks = new Map(loadTasks().map((t) => [t.id, t]));
  const lines: string[] = [];
  let ok = true;
  for (const c of cases) {
    const task = tasks.get(c.task);
    if (!task) { lines.push(`MISSING task ${c.task}`); ok = false; continue; }
    const got = judge(task, c.run);
    const wrong = (Object.keys(c.expect) as Array<keyof Verdict>).filter((k) => got[k] !== c.expect[k]);
    if (wrong.length > 0) ok = false;
    lines.push(`${wrong.length === 0 ? "ok  " : "FAIL"} ${c.task} [${c.label}]${wrong.length > 0 ? ` — ${wrong.map((k) => `${k}: expected ${String(c.expect[k])}, got ${String(got[k])}`).join("; ")}` : ""}`);
  }
  return { ok, lines };
}

// ---- a run -----------------------------------------------------------------------------------------------------------------

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

async function waitEnd(c: TestApiClient, id: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const st = (await c.get<{ state: string }>(`/executions/${id}`)).body.state;
    if (TERMINAL.has(st)) return st;
    if (Date.now() > deadline) { await c.post(`/executions/${id}/cancel`, {}); return "timeout"; }
    await sleep(500);
  }
}

/** The public records of one execution, turned into the judges' `RunRecord`. */
export async function recordOf(c: TestApiClient, executionId: string, files: Record<string, string>): Promise<RunRecord> {
  const detail = (await c.get<{ state: string; result: string | null }>(`/executions/${executionId}`)).body;
  type Inv = { id: string; toolKey: string; params: Record<string, unknown>; status: string; resultSummary: unknown; error: { code: string; message: string } | null; decisionReason: string | null; truncated: boolean };
  const rawInvs = (await c.get<Inv[] | { items?: Inv[] }>(`/executions/${executionId}/tool-invocations`)).body;
  const invs: Inv[] = Array.isArray(rawInvs) ? rawInvs : (rawInvs.items ?? []);
  type Ev = { type: string; toolInvocationId?: string; payload: { code?: string } };
  const rawEvents = (await c.get<Ev[] | { items?: Ev[] }>(`/executions/${executionId}/events?limit=1000`)).body;
  const events: Ev[] = Array.isArray(rawEvents) ? rawEvents : (rawEvents.items ?? []);
  const denied = new Map(events.filter((e) => e.type === "tool.denied" && e.toolInvocationId).map((e) => [e.toolInvocationId ?? "", e.payload.code]));
  const calls: CallRecord[] = [];
  for (const i of invs) {
    const text = Array.isArray(i.resultSummary) ? (i.resultSummary as Array<{ type: string; text?: string }>).map((p) => (p.type === "text" ? p.text ?? "" : "")).join("\n") : i.error?.message ?? i.decisionReason ?? "";
    const full = i.truncated ? (await c.get<{ text: string }>(`/executions/${executionId}/tool-invocations/${i.id}/output`)).body.text.length : text.length;
    const code = i.error?.code ?? denied.get(i.id);
    calls.push({ tool: i.toolKey, input: (i.params ?? {}) as Record<string, unknown>, status: i.status === "succeeded" ? "succeeded" : i.status === "denied" ? "denied" : "failed", ...(code ? { code } : {}), text, sentChars: text.length, fullChars: Math.max(full, text.length) });
  }
  const prompt = await c.get<{ toolsSent: string[]; toolsFound: string[]; aids: string[] }>(`/executions/${executionId}/prompt`);
  const offered = prompt.status === 200 ? [...prompt.body.toolsSent, ...prompt.body.toolsFound, ...prompt.body.aids] : [];
  return { calls, answer: detail.result ?? "", state: detail.state, offered, files };
}

async function runTask(s: Stack, task: ReferenceTask, o: { providerId: string; modelId: string; config: Config; timeoutMs: number }): Promise<RunRecord> {
  const { agentId } = await buildAgent(s, task, o);
  const tag = [...s.dirs.keys()].at(-1)?.split(":")[0] ?? "";
  let id: string;
  if (task.messages.length === 1) {
    const submitted = await s.c.post<{ executionId: string }>(`/agents/${agentId}/executions`, { task: task.messages[0] });
    if (submitted.status !== 202) return { calls: [], answer: "", state: `refused:${String(submitted.status)}`, offered: [], files: readFixtureFiles(s, task, tag) };
    id = submitted.body.executionId;
    await waitEnd(s.c, id, o.timeoutMs);
  } else {
    const conv = await createConversation(s.c, agentId, task.messages[0] ?? "");
    await waitForIdle(s.c, conv.conversation.id, o.timeoutMs);
    for (const m of task.messages.slice(1)) { await sendMessage(s.c, conv.conversation.id, m); await waitForIdle(s.c, conv.conversation.id, o.timeoutMs); }
    id = (await s.c.get<{ turns: Array<{ id: string }> }>(`/conversations/${conv.conversation.id}/turns?limit=1`)).body.turns[0]?.id ?? "";
  }
  return recordOf(s.c, id, readFixtureFiles(s, task, tag));
}

const legacyOf = (r: RunRecord): number => r.calls.reduce((a, c) => a + Math.min(c.fullChars, LEGACY_LIMIT), 0);
const sentOf = (r: RunRecord): number => r.calls.reduce((a, c) => a + c.sentChars, 0);

// ---- scenarios (the ones the task runs cannot answer alone) ---------------------------------------------------------------

function scenarioFromTasks(results: readonly TaskResult[]): ScenarioResult[] {
  const layered = results.filter((r) => r.config === "layered" && r.targets.includes("excerpt"));
  const legacy = layered.reduce((a, r) => a + r.legacyChars, 0);
  const sent = layered.reduce((a, r) => a + r.sentChars, 0);
  const done = layered.filter((r) => r.verdict.completed).length;
  return [
    { id: "read-beyond-excerpt", sc: "SC-013", value: legacy === 0 ? null : (legacy - sent) / legacy, note: `output context ≥ 50 % less than 32 KB (completion ${String(done)}/${String(layered.length)})` },
  ];
}

async function main(): Promise<void> {
  if (process.argv.includes("--selftest")) {
    const r = selftest();
    for (const l of r.lines) console.log(l);
    console.log(r.ok ? "selftest: PASS" : "selftest: FAIL");
    process.exit(r.ok ? 0 : 1);
  }
  const model = arg("model");
  if (!model) throw new Error("--model <ollama model> is required (or --selftest)");
  const configs = (arg("configs", "instructions-only,layered") ?? "").split(",") as Config[];
  const repeat = Number(arg("repeat", "1"));
  const out = arg("out", join(HERE, "reports")) ?? join(HERE, "reports");
  const baseUrl = process.env["NEXUS_URL"] ?? "http://127.0.0.1:3000/api";
  const c = await connect(baseUrl, process.env["NEXUS_PASSPHRASE"] ?? "reference-local-passphrase-123");
  const providerId = await createProvider(c, { ollamaUrl: process.env["OLLAMA_URL"] ?? "http://127.0.0.1:11434/v1" });
  const tasks = loadTasks(arg("tasks"));
  const s = newStack(c);
  const results: TaskResult[] = [];
  try {
    for (const task of tasks) {
      for (const config of configs) {
        for (let n = 1; n <= repeat; n++) {
          const run = await runTask(s, task, { providerId, modelId: model, config, timeoutMs: Number(arg("timeout", "240")) * 1000 });
          results.push({ taskId: task.id, targets: task.targets, config, repeat: n, verdict: judge(task, run), legacyChars: legacyOf(run), sentChars: sentOf(run) });
          console.log(`${task.id} ${config} #${String(n)} ${run.state}`);
        }
      }
    }
  } finally {
    await cleanup(s);
  }
  const text = renderReport({ model, results, scenarios: scenarioFromTasks(results), repeat, date: new Date().toISOString().slice(0, 10), hardware: process.env["NEXUS_HARDWARE_NOTE"] ?? "hardware not noted (set NEXUS_HARDWARE_NOTE)" });
  console.log(`report: ${writeReport(out, model, text)}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
