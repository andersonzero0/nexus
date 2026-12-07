import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createConversation, TestApiClient, waitForIdle } from "@nexus/testkit";
import { recordOf } from "../reference/run.ts";
import type { RunRecord } from "../reference/types.ts";

/**
 * GUI baseline (browser + desktop) against the RUNNING local stack, through the public REST API only.
 *
 *   NEXUS_PASSPHRASE=... node tests/baseline-gui/run.ts --model gemma4:e2b [--repeat 3] [--variant <name>] [--tasks 'g01*,g04*'] [--via task|conversation] [--timeout 240] [--keep] [--label <prefix for the report files>] [--provider "Local Ollama"]
 *
 * Each run gets a fresh throwaway agent (least privilege: only the tools of the task, grants on the existing Machine's browser/desktop,
 * the owner's approval policies untouched). The browser is reset to one blank tab before each run. Agents are deleted at the end.
 * A run that needs an approval is recorded as `needs_approval`; it is not auto-approved.
 */
const HERE = dirname(fileURLToPath(import.meta.url));

interface GuiTask {
  readonly id: string;
  readonly family: string;
  readonly needsVision?: boolean;
  readonly tools: readonly string[];
  readonly message: string;
  /** Shell commands run in the Machine before the run (as the desktop user, on its display), e.g. to open a window the task starts from. */
  readonly setup?: readonly string[];
  readonly success: {
    readonly answer?: string;
    readonly finalUrl?: string;
    /** A directory inside the Machine that must exist. */
    readonly dir?: string;
    /** A file inside the Machine that must exist and contain this text. */
    readonly file?: { readonly path: string; readonly contains: string };
    /** A path inside the Machine that must exist (file or directory). */
    readonly exists?: string;
    /** A path inside the Machine that must NOT exist (e.g. a deleted or moved file). */
    readonly absent?: string;
    /** A process name that must be running in the Machine at the end. */
    readonly process?: string;
  };
  readonly maxSteps: number;
}

interface Result {
  readonly model: string;
  /** What is being compared (e.g. "base", "ui"); `compare.ts` puts one column per variant. */
  readonly variant: string;
  readonly task: string;
  readonly family: string;
  readonly repeat: number;
  readonly via: string;
  readonly state: string;
  readonly ok: boolean;
  readonly why: string;
  readonly steps: number;
  readonly toolCalls: number;
  readonly failedCalls: number;
  readonly firstFailure: string;
  readonly seconds: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly answer: string;
  readonly finalUrl: string;
}

const arg = (name: string, fallback?: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

const CAPABILITY_OF: Record<string, string> = {
  "browser.navigate": "browser.navigate", "browser.read_page": "browser.read", "browser.screenshot": "browser.read", "browser.click": "browser.interact", "browser.type": "browser.interact", "browser.select": "browser.interact", "browser.press": "browser.interact",
  "desktop.screenshot": "desktop.view", "desktop.mouse": "desktop.input", "desktop.keyboard": "desktop.input",
};

function envContainer(): string {
  const name = execFileSync("docker", ["ps", "--format", "{{.Names}}", "--filter", "name=nexus-env-"], { encoding: "utf8" }).split("\n").find((n) => n.trim());
  if (!name) throw new Error("no running nexus environment container");
  return name.trim();
}
const cdp = (container: string, path: string, method = "GET"): string => execFileSync("docker", ["exec", container, "curl", "-s", "-m", "5", "-X", method, `http://127.0.0.1:9222${path}`], { encoding: "utf8" });

/** One blank tab: open about:blank, close every other page, so the final URL belongs to this run only. */
function resetBrowser(container: string): void {
  const before = JSON.parse(cdp(container, "/json/list") || "[]") as Array<{ id: string; type: string }>;
  cdp(container, "/json/new?about:blank", "PUT");
  for (const p of before.filter((x) => x.type === "page")) cdp(container, `/json/close/${p.id}`);
}
/** Runs a command in the Machine as the desktop user, on its display. Returns stdout, or "" when it fails. */
function inMachine(container: string, command: string): string {
  try {
    return execFileSync("docker", ["exec", "-u", "abc", "-e", "DISPLAY=:1", container, "sh", "-c", command], { encoding: "utf8", timeout: 20_000 });
  } catch {
    return "";
  }
}

/** Clean slate for the non-browser tasks: no file-manager windows and none of the files or folders the tasks create. */
function resetMachine(container: string, task: GuiTask): void {
  inMachine(container, "pkill -i -x thunar; pkill -x xfce4-appfinder; rm -rf /tmp/nexus-g*; xdotool key Escape; sleep 1; true");
  for (const command of task.setup ?? []) inMachine(container, command);
  if ((task.setup ?? []).length > 0) execFileSync("sleep", ["2"]);
}

/** What the Machine itself shows at the end (file, process); undefined when every such check holds. */
function machineCheck(container: string, task: GuiTask): string | undefined {
  const f = task.success.file;
  if (f) {
    const text = inMachine(container, `cat ${f.path} 2>/dev/null`);
    if (!text.includes(f.contains)) return `file ${f.path} ${text ? `has "${text.trim().slice(0, 60)}"` : "does not exist"}, expected "${f.contains}"`;
  }
  if (task.success.dir && inMachine(container, `test -d ${task.success.dir} && echo yes`).trim() !== "yes") return `directory ${task.success.dir} does not exist`;
  if (task.success.exists && inMachine(container, `test -e ${task.success.exists} && echo yes`).trim() !== "yes") return `${task.success.exists} does not exist`;
  if (task.success.absent && inMachine(container, `test -e ${task.success.absent} && echo yes`).trim() === "yes") return `${task.success.absent} still exists`;
  if (task.success.process && inMachine(container, `pgrep -x ${task.success.process}`).trim() === "") return `process ${task.success.process} is not running`;
  return undefined;
}

function finalUrl(container: string): string {
  const pages = JSON.parse(cdp(container, "/json/list") || "[]") as Array<{ type: string; url: string }>;
  return pages.filter((p) => p.type === "page").map((p) => p.url).join(" | ");
}

async function login(baseUrl: string, passphrase: string): Promise<TestApiClient> {
  const c = new TestApiClient(baseUrl.replace(/\/$/, ""), { origin: new URL(baseUrl).origin });
  const r = await c.post("/auth/login", { passphrase });
  if (r.status !== 200 && r.status !== 204) throw new Error(`cannot sign in: ${String(r.status)} ${r.text}`);
  return c;
}

async function waitEnd(c: TestApiClient, id: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const st = (await c.get<{ state: string }>(`/executions/${id}`)).body.state;
    if (TERMINAL.has(st)) return st;
    if (st === "suspended" || st === "waiting_approval") { const again = (await c.get<{ state: string }>(`/executions/${id}`)).body.state; if (again === st) { await c.post(`/executions/${id}/cancel`, {}); return "needs_approval"; } }
    if (Date.now() > deadline) { await c.post(`/executions/${id}/cancel`, {}); return "timeout"; }
    await sleep(1000);
  }
}

function judge(task: GuiTask, run: RunRecord, url: string, state: string, machine?: string): { ok: boolean; why: string } {
  if (state !== "completed") return { ok: false, why: `state ${state}` };
  if (task.success.answer && !new RegExp(task.success.answer, "i").test(run.answer)) return { ok: false, why: `answer does not match /${task.success.answer}/` };
  if (machine) return { ok: false, why: machine };
  if (task.success.finalUrl && !new RegExp(task.success.finalUrl, "i").test(url)) return { ok: false, why: `final URL ${url || "(none)"} does not match /${task.success.finalUrl}/` };
  return { ok: true, why: "" };
}

async function main(): Promise<void> {
  const model = arg("model");
  const passphrase = process.env["NEXUS_PASSPHRASE"];
  if (!model || !passphrase) throw new Error("--model <name> and NEXUS_PASSPHRASE are required");
  const via = arg("via", "task") ?? "task";
  const repeat = Number(arg("repeat", "3"));
  const variant = arg("variant") ?? arg("label") ?? "base";
  const timeoutMs = Number(arg("timeout", "240")) * 1000;
  const globs = (arg("tasks") ?? "").split(",").filter(Boolean);
  const res = globs.map((g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`));
  const tasks = (JSON.parse(readFileSync(join(HERE, "tasks.json"), "utf8")) as GuiTask[]).filter((t) => res.length === 0 || res.some((re) => re.test(t.id)));
  if (tasks.length === 0) throw new Error("no task matches --tasks");

  const c = await login(process.env["NEXUS_URL"] ?? "http://127.0.0.1:7700/api", passphrase);
  const providers = (await c.get<Array<{ id: string; label: string }>>("/providers")).body;
  const provider = providers.find((p) => p.label === (arg("provider", "Local Ollama") ?? ""));
  if (!provider) throw new Error(`provider not found; have: ${providers.map((p) => p.label).join(", ")}`);
  const resources = (await c.get<Array<{ id: string; type: string; status?: string }>>("/resources")).body;
  const browser = resources.find((r) => r.type === "browser");
  const desktop = resources.find((r) => r.type === "desktop");
  if (!browser || !desktop) throw new Error("the Machine's browser/desktop resources were not found");
  const container = envContainer();

  const created: string[] = [];
  const results: Result[] = [];
  try {
    for (const task of tasks) {
      for (let n = 1; n <= repeat; n++) {
        resetBrowser(container);
        resetMachine(container, task);
        const made = await c.post<{ id: string }>("/agents", {
          name: `GUI baseline ${task.id} ${Math.random().toString(36).slice(2, 6)}`.slice(0, 80), instructions: "You use the computer through the tools you are given. Be brief.",
          providerCredentialId: provider.id, modelId: model, memoryMode: "none", limits: { maxSteps: task.maxSteps }, toolKeys: [...task.tools],
        });
        if (made.status !== 201 && made.status !== 200) throw new Error(`cannot create the agent: ${String(made.status)} ${made.text.slice(0, 300)}`);
        const agent = made.body;
        created.push(agent.id);
        const byResource = new Map<string, Set<string>>();
        for (const t of task.tools) {
          const res = t.startsWith("browser.") ? browser : desktop;
          byResource.set(res.id, (byResource.get(res.id) ?? new Set()).add(CAPABILITY_OF[t] ?? ""));
        }
        for (const [resourceId, caps] of byResource) await c.post("/grants", { agentId: agent.id, targetKind: "resource", resourceId, capabilities: [...caps] });

        const started = Date.now();
        let executionId: string;
        let state: string;
        if (via === "conversation") {
          const conv = await createConversation(c, agent.id, task.message);
          await waitForIdle(c, conv.conversation.id, timeoutMs);
          executionId = (await c.get<{ turns: Array<{ id: string }> }>(`/conversations/${conv.conversation.id}/turns?limit=1`)).body.turns[0]?.id ?? "";
          state = (await c.get<{ state: string }>(`/executions/${executionId}`)).body.state;
        } else {
          const submitted = await c.post<{ executionId: string }>(`/agents/${agent.id}/executions`, { task: task.message });
          if (submitted.status !== 202) { results.push({ model, variant, task: task.id, family: task.family, repeat: n, via, state: `refused:${String(submitted.status)}`, ok: false, why: submitted.text.slice(0, 500), steps: 0, toolCalls: 0, failedCalls: 0, firstFailure: "", seconds: 0, inputTokens: 0, outputTokens: 0, answer: "", finalUrl: "" }); console.log(`REFUSED ${task.id} ${String(submitted.status)} ${submitted.text.slice(0, 500)}`); continue; }
          executionId = submitted.body.executionId;
          state = await waitEnd(c, executionId, timeoutMs);
        }
        const seconds = Math.round((Date.now() - started) / 1000);
        const run = await recordOf(c, executionId, {});
        const url = finalUrl(container);
        const verdict = judge(task, run, url, state, machineCheck(container, task));
        const detail = (await c.get<{ steps?: Array<{ usage?: { inputTokens?: number; outputTokens?: number } }> }>(`/executions/${executionId}/steps`)).body;
        const steps = Array.isArray(detail) ? detail as Array<{ usage?: { inputTokens?: number; outputTokens?: number } }> : (detail.steps ?? []);
        const failed = run.calls.filter((x) => x.status !== "succeeded");
        const r: Result = {
          model, variant, task: task.id, family: task.family, repeat: n, via, state, ok: verdict.ok, why: verdict.why, steps: steps.length, toolCalls: run.calls.length, failedCalls: failed.length,
          firstFailure: failed[0] ? `${failed[0].tool}: ${failed[0].code ?? ""} ${failed[0].text}`.slice(0, 160) : "", seconds,
          inputTokens: steps.reduce((a, s) => a + (s.usage?.inputTokens ?? 0), 0), outputTokens: steps.reduce((a, s) => a + (s.usage?.outputTokens ?? 0), 0), answer: run.answer.slice(0, 200), finalUrl: url,
        };
        results.push(r);
        console.log(`${r.ok ? "PASS" : "FAIL"} ${task.id} #${String(n)} ${state} ${String(seconds)}s steps=${String(r.steps)} calls=${String(r.toolCalls)}/${String(r.failedCalls)} failed ${r.why ? `— ${r.why}` : ""}${r.firstFailure ? ` | ${r.firstFailure}` : ""}`);
      }
    }
  } finally {
    if (process.argv.includes("--keep")) console.log(`kept agents: ${created.join(", ")}`);
    else for (const id of created) await c.request("DELETE", `/agents/${id}?deleteHistory=true`).catch(() => undefined);
  }

  const dir = join(HERE, "reports");
  mkdirSync(dir, { recursive: true });
  const label = arg("label");
  const prefix = label ?? (variant === "base" ? "" : variant);
  const stamp = `${prefix ? `${prefix}-` : ""}${new Date().toISOString().slice(0, 10)}-${model.replace(/[^\w.-]+/g, "_")}-${via}`;
  writeFileSync(join(dir, `${stamp}.json`), JSON.stringify(results, null, 2));
  const rows = results.map((r) => `| ${r.task} | ${r.ok ? "PASS" : "FAIL"} | ${r.state} | ${String(r.seconds)} | ${String(r.steps)} | ${String(r.toolCalls)}/${String(r.failedCalls)} | ${String(r.inputTokens)}/${String(r.outputTokens)} | ${(r.why || r.firstFailure).replace(/\|/g, "/")} |`);
  const pass = results.filter((r) => r.ok).length;
  writeFileSync(join(dir, `${stamp}.md`), `# GUI baseline — ${model} (${via})\n\n${String(pass)}/${String(results.length)} passed\n\n| task | result | state | s | steps | calls/failed | tokens in/out | note |\n|---|---|---|---|---|---|---|---|\n${rows.join("\n")}\n`);
  console.log(`\n${String(pass)}/${String(results.length)} passed — report: ${join(dir, `${stamp}.md`)}`);
}

await main();
