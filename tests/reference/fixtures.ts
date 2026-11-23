import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startTestMcpServer, TestApiClient, type TestMcpServer } from "@nexus/testkit";
import type { ReferenceTask } from "./types.ts";

/** Fixtures are created through the public REST API only (contracts/reference-set.md): the run measures what the owner gets. */

export interface Stack {
  readonly c: TestApiClient;
  readonly root: string;
  readonly servers: TestMcpServer[];
  /** Folder resource name → directory on disk (for reading the files back). */
  readonly dirs: Map<string, string>;
}

export async function connect(baseUrl: string, passphrase: string): Promise<TestApiClient> {
  const c = new TestApiClient(baseUrl.replace(/\/$/, ""), { origin: new URL(baseUrl).origin });
  const setup = await c.post("/auth/setup", { passphrase });
  if (setup.status !== 204 && setup.status !== 201 && setup.status !== 200) {
    const login = await c.post("/auth/login", { passphrase });
    if (login.status !== 204 && login.status !== 200) throw new Error(`cannot sign in: ${String(login.status)} ${login.text}`);
  }
  return c;
}

export const newStack = (c: TestApiClient): Stack => ({ c, root: mkdtempSync(join(tmpdir(), "nexus-ref-")), servers: [], dirs: new Map() });

export async function cleanup(s: Stack): Promise<void> {
  for (const srv of s.servers) await srv.close();
  rmSync(s.root, { recursive: true, force: true });
}

async function ok<T>(what: string, r: Promise<{ status: number; body: T; text: string }>, expected: readonly number[] = [200, 201]): Promise<T> {
  const res = await r;
  if (!expected.includes(res.status)) throw new Error(`${what} failed: ${String(res.status)} ${res.text}`);
  return res.body;
}

/** `{{log:N:fact}}` → N lines of routine log output ending with `fact` (a fact only the tail holds). */
export function expandContent(content: string): string {
  const m = /^\{\{log:(\d+):(.*)\}\}$/s.exec(content);
  if (!m) return content;
  const lines = Array.from({ length: Number(m[1]) }, (_, i) => `2026-11-23T10:${String(i % 60).padStart(2, "0")}:00Z INFO worker-${String(i % 7)} processed batch ${String(i)} without problems`);
  return `${[...lines, m[2] ?? ""].join("\n")}\n`;
}

export async function createProvider(c: TestApiClient, o: { selftest?: boolean; ollamaUrl: string }): Promise<string> {
  const label = `Reference ${Date.now().toString(36)}`;
  const body = o.selftest ? { kind: "scripted", label } : { kind: "openai_compatible", label, baseUrl: o.ollamaUrl };
  const p = await ok<{ id: string }>("create provider", c.post("/providers", body));
  await ok("verify provider", c.post(`/providers/${p.id}/verify`), [200]);
  return p.id;
}

const GRANTS: Record<string, string[]> = {
  ro: ["host_fs.read"],
  rw: ["host_fs.read", "host_fs.write", "host_fs.delete"],
};

const APPROVAL_CAPABILITIES: ReadonlySet<string> = new Set(["host_fs.write", "host_fs.delete", "host_terminal.exec"]);

export type Config = "instructions-only" | "layered";

/** One fresh agent with the task's resources, grants, integrations and memory. Returns what the run needs. */
export async function buildAgent(s: Stack, task: ReferenceTask, o: { providerId: string; modelId: string; config: Config }): Promise<{ agentId: string }> {
  const { c } = s;
  const tag = `${task.id}-${Math.random().toString(36).slice(2, 7)}`;
  const toolKeys = [...task.fixture.tools];
  const resourceIds: Array<{ id: string; capabilities: string[] }> = [];
  const toolGrants: string[] = [];

  for (const r of task.fixture.resources) {
    const dir = join(s.root, `${tag}-${r.name.replace(/\W+/g, "_")}`);
    mkdirSync(dir, { recursive: true });
    if (r.type === "host_folder") {
      for (const [rel, content] of Object.entries(r.files ?? {})) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true });
        writeFileSync(join(dir, rel), expandContent(content));
      }
      s.dirs.set(`${tag}:${r.name}`, dir);
      const made = await ok<{ id: string }>(`folder ${r.name}`, c.post("/host/folders", { name: `${r.name}`, path: dir, mode: r.mode ?? "ro" }));
      resourceIds.push({ id: made.id, capabilities: GRANTS[r.mode ?? "ro"] ?? [] });
    } else {
      const made = await ok<{ id: string }>(`terminal ${r.name}`, c.post("/host/terminal", { name: r.name, allowedCommands: (r.commands ?? []).map((path) => ({ path })), allowedCwds: [dir], timeoutS: 10 }));
      resourceIds.push({ id: made.id, capabilities: ["host_terminal.exec"] });
    }
  }

  for (const i of task.fixture.integrations ?? []) {
    const server = await startTestMcpServer(i.instructions ? { instructions: i.instructions } : {});
    s.servers.push(server);
    const made = await ok<{ tools: Array<{ id: string; key: string }> }>(`integration ${i.name}`, c.post("/integrations", { name: `${i.name} ${tag}`, kind: "mcp_streamable_http", url: server.url }));
    toolKeys.push(...made.tools.map((t) => t.key));
    toolGrants.push(...made.tools.map((t) => t.id)); // an integration tool is granted tool by tool
  }

  const agent = await ok<{ id: string }>("create agent", c.post("/agents", {
    name: `Ref ${tag}`.slice(0, 80),
    instructions: "You help the owner with files and commands on their computer.",
    providerCredentialId: o.providerId,
    modelId: o.modelId,
    memoryMode: task.fixture.memoryMode,
    limits: { maxSteps: task.maxSteps },
    toolKeys,
  }));
  for (const r of resourceIds) await ok("grant", c.post("/grants", { agentId: agent.id, targetKind: "resource", resourceId: r.id, capabilities: r.capabilities }));
  for (const toolId of toolGrants) await ok("tool grant", c.post("/grants", { agentId: agent.id, targetKind: "tool", toolId, capabilities: ["mcp.invoke"] }));
  // unattended runs: the fixture's own resources do not ask first (policies scoped to those resources only; the owner's defaults stay as they are)
  for (const r of resourceIds) {
    for (const capabilityKey of r.capabilities.filter((k) => APPROVAL_CAPABILITIES.has(k))) {
      const made = await c.post("/approval-policies", { resourceId: r.id, capabilityKey, requiresApproval: false });
      if (made.status === 201 || made.status === 200) continue;
      const existing = await ok<Array<{ id: string; resourceId: string | null; capabilityKey: string }>>("policies", c.get("/approval-policies"));
      const policy = existing.find((p) => p.resourceId === r.id && p.capabilityKey === capabilityKey);
      if (policy) await ok("policy", c.patch(`/approval-policies/${policy.id}`, { requiresApproval: false }), [200]);
    }
  }

  for (const m of task.fixture.memory ?? []) await ok("memory", c.post(`/agents/${agent.id}/memory`, { content: m.content, type: m.type }));
  if (o.config === "instructions-only") {
    await ok("settings", c.patch(`/agents/${agent.id}/prompt-settings`, { baseMode: "off", remindersEnabled: false, tools: { selectionEnabled: false } }), [200]);
  }
  return { agentId: agent.id };
}

/** Final content of every fixture file, `Folder/relative/path` → text. */
export function readFixtureFiles(s: Stack, task: ReferenceTask, tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of task.fixture.resources) {
    if (r.type !== "host_folder") continue;
    for (const key of [...s.dirs.keys()].filter((k) => k.endsWith(`:${r.name}`) && k.startsWith(tag))) {
      const dir = s.dirs.get(key) ?? "";
      for (const rel of Object.keys(r.files ?? {})) { try { out[`${r.name}/${rel}`] = readFileSync(join(dir, rel), "utf8"); } catch { /* removed by the agent */ } }
      for (const rel of ["hello.txt", "notes.txt", "new.txt", "todo.txt"]) { try { out[`${r.name}/${rel}`] ??= readFileSync(join(dir, rel), "utf8"); } catch { /* not created */ } }
    }
  }
  return out;
}
