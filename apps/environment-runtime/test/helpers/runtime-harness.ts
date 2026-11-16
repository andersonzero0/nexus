import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import Docker from "dockerode";
import { LINUX_DESKTOP_MANIFEST, type EnvRuntimeEvent, type TemplateManifest } from "@nexus/contracts";
import type { HostResources } from "../../src/capacity/capacity.js";
import type { RuntimeConfig } from "../../src/config.js";
import { startEnvironmentRuntime, type RunningRuntime, type RuntimeOverrides } from "../../src/runtime.js";
import { TemplateRegistry } from "../../src/templates/registry.js";

const sh = promisify(execFile);

export const FAKE_IMAGE = "nexus-test-fake-env-agent:2";
export const MISSING_IMAGE = "nexus-test-missing-image:1";
export const TEMPLATE_READY = "test-desktop";
export const TEMPLATE_MISSING = "test-missing";

const AGENT_JS = `
const http = require("http");
const token = process.env.NEXUS_ENV_AGENT_TOKEN || "";
http.createServer((req, res) => {
  if (req.headers.authorization !== "Bearer " + token) { res.writeHead(401).end(); return; }
  if (req.url === "/health") {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ready: true, display: ":1", resolution: { width: 1280, height: 720 }, chromium: "running" }));
  } else res.writeHead(404).end();
}).listen(7801, "0.0.0.0", () => console.log("fake env-agent listening"));
process.on("SIGTERM", () => process.exit(0));
`;

/** Builds (once, cached by Docker) a ~150 MB image that answers the env-agent `/health` contract. */
export async function ensureFakeImage(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "nexus-fake-agent-"));
  try {
    writeFileSync(join(dir, "agent.js"), AGENT_JS);
    writeFileSync(join(dir, "Dockerfile"), 'FROM node:24.15.0-alpine\nCOPY agent.js /agent.js\nCMD ["node", "/agent.js"]\n');
    await sh("docker", ["build", "-q", "-t", FAKE_IMAGE, dir]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function manifestFor(key: string, imageRef: string): TemplateManifest {
  return { ...LINUX_DESKTOP_MANIFEST, key, image: { ...LINUX_DESKTOP_MANIFEST.image, ref: imageRef } };
}

export function testTemplates(): TemplateRegistry {
  return new TemplateRegistry([
    { key: TEMPLATE_READY, imageRef: FAKE_IMAGE, manifest: manifestFor(TEMPLATE_READY, FAKE_IMAGE) },
    { key: TEMPLATE_MISSING, imageRef: MISSING_IMAGE, manifest: manifestFor(TEMPLATE_MISSING, MISSING_IMAGE) },
  ]);
}

/** A host with fixed resources so capacity assertions do not depend on the machine running the tests. */
export function fixedHost(cpu = 4, memoryMb = 8192): HostResources {
  return { cpuCoresTotal: () => cpu, memoryMbTotal: () => memoryMb, memoryMbAvailable: () => memoryMb };
}

export interface ApiResponse<T = Record<string, unknown>> {
  readonly status: number;
  readonly body: T;
}

export interface TestRuntime {
  readonly runtime: RunningRuntime;
  readonly docker: Docker;
  readonly created: Set<string>;
  readonly events: EnvRuntimeEvent[];
  api<T = Record<string, unknown>>(method: string, path: string, body?: unknown, bearer?: string | null): Promise<ApiResponse<T>>;
  /** Creates an environment through the API and remembers it for cleanup. */
  createEnv(over?: Record<string, unknown>): Promise<{ id: string; res: ApiResponse }>;
  stop(): Promise<void>;
}

export interface TestRuntimeOptions extends RuntimeOverrides {
  readonly healthTimeoutMs?: number;
}

export function secrets(): { envAgentToken: string; streamPassword: string; streamMasterToken: string } {
  return { envAgentToken: `agent-${randomUUID()}`, streamPassword: `pass-${randomUUID().slice(0, 16)}`, streamMasterToken: `master-${randomUUID()}` };
}

/** Boots a real runtime (real Docker) on a temporary socket and records every environment it creates for cleanup. */
export async function startTestRuntime(options: TestRuntimeOptions = {}): Promise<TestRuntime> {
  const dataDir = mkdtempSync(join(tmpdir(), "nexus-envrt-"));
  const config: RuntimeConfig = {
    dataDir,
    socketPath: join(dataDir, "run", "env-runtime.sock"),
    tokenPath: join(dataDir, "secrets", "env-runtime.token"),
    repoRoot: process.cwd(),
    healthTimeoutMs: options.healthTimeoutMs ?? 30_000,
    hostReserveMemoryMb: 0,
  };
  const runtime = await startEnvironmentRuntime(config, { templates: testTemplates(), host: fixedHost(256, 1_048_576), ...options });
  const docker = new Docker();
  const created = new Set<string>();
  const events: EnvRuntimeEvent[] = [];
  runtime.hub.subscribe((e) => events.push(e));

  const api = <T,>(method: string, path: string, body?: unknown, bearer: string | null = runtime.token): Promise<ApiResponse<T>> =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = request({ socketPath: runtime.socketPath, path: `/v1${path}`, method, headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({ status: res.statusCode ?? 0, body: (text ? JSON.parse(text) : {}) as T });
        });
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });

  return {
    runtime,
    docker,
    created,
    events,
    api,
    async createEnv(over = {}) {
      const id = (over["id"] as string | undefined) ?? randomUUID();
      created.add(id);
      const res = await api<Record<string, unknown>>("POST", "/environments", { id, templateKey: TEMPLATE_READY, cpuCores: 1, memoryMb: 2048, secrets: secrets(), ...over });
      return { id, res };
    },
    async stop() {
      for (const id of created) await api("DELETE", `/environments/${id}`).catch(() => undefined);
      await runtime.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
