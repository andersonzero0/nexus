import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { INTERNAL_SOCKET_RELATIVE, RUNTIME_TOKEN_RELATIVE } from "@nexus/contracts";
import { z } from "zod";

const EnvSchema = z.object({
  NEXUS_DATA: z.string().min(1).optional(),
  REDIS_URL: z.string().min(1),
  NEXUS_RUNTIME_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(3),
  NEXUS_DEV_SCRIPTED_PROVIDER: z.enum(["0", "1"]).default("0"),
  /** `mastra` (default, ADR-0002) or `direct` (SDK/fetch adapters). */
  NEXUS_ENGINE: z.enum(["mastra", "direct"]).default("mastra"),
  NEXUS_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(200).max(10_000).default(2000),
  NEXUS_SCRIPT_DIR: z.string().optional(),
  NEXUS_SCRIPT_FILE: z.string().optional(),
  NEXUS_LOG_LEVEL: z.enum(["error", "warn", "info", "debug", "silent"]).default("info"),
});

export interface RuntimeConfig {
  readonly dataDir: string;
  readonly socketPath: string;
  readonly tokenPath: string;
  readonly redisUrl: string;
  readonly concurrency: number;
  readonly scriptedProvider: boolean;
  readonly engine: "mastra" | "direct";
  readonly heartbeatIntervalMs: number;
  readonly scriptDir: string | undefined;
  readonly scriptFile: string | undefined;
  readonly logLevel: "error" | "warn" | "info" | "debug" | "silent";
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid runtime configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
  const e = parsed.data;
  const raw = e.NEXUS_DATA?.startsWith("~/") ? join(homedir(), e.NEXUS_DATA.slice(2)) : (e.NEXUS_DATA ?? join(homedir(), ".local/share/nexus"));
  const dataDir = isAbsolute(raw) ? raw : resolve(raw);
  return {
    dataDir,
    socketPath: join(dataDir, INTERNAL_SOCKET_RELATIVE),
    tokenPath: join(dataDir, RUNTIME_TOKEN_RELATIVE),
    redisUrl: e.REDIS_URL,
    concurrency: e.NEXUS_RUNTIME_CONCURRENCY,
    scriptedProvider: e.NEXUS_DEV_SCRIPTED_PROVIDER === "1",
    engine: e.NEXUS_ENGINE,
    heartbeatIntervalMs: e.NEXUS_HEARTBEAT_INTERVAL_MS,
    scriptDir: e.NEXUS_SCRIPT_DIR,
    scriptFile: e.NEXUS_SCRIPT_FILE,
    logLevel: e.NEXUS_LOG_LEVEL,
  };
}

/** Tiny leveled logger. Callers must never pass secrets, API keys or tool outputs at `info`. */
export interface Logger {
  error(msg: string, extra?: Record<string, unknown>): void;
  warn(msg: string, extra?: Record<string, unknown>): void;
  info(msg: string, extra?: Record<string, unknown>): void;
  debug(msg: string, extra?: Record<string, unknown>): void;
}

const ORDER = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 } as const;
export function createLogger(level: RuntimeConfig["logLevel"], redact: (s: string) => string = (s) => s): Logger {
  const emit = (lvl: Exclude<RuntimeConfig["logLevel"], "silent">, msg: string, extra?: Record<string, unknown>): void => {
    if (ORDER[lvl] > ORDER[level]) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level: lvl, msg, ...(extra ?? {}) });
    console.error(redact(line));
  };
  return { error: (m, x) => { emit("error", m, x); }, warn: (m, x) => { emit("warn", m, x); }, info: (m, x) => { emit("info", m, x); }, debug: (m, x) => { emit("debug", m, x); } };
}
