import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { parseOtlpHeaders, resolveOtlpEndpoint } from "@nexus/telemetry";
import { z } from "zod";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

const EnvSchema = z.object({
  NEXUS_DATA: z.string().min(1).optional(),
  NEXUS_WEB_PORT: z.coerce.number().int().min(1).max(65535).default(7700),
  NEXUS_CONTROL_PLANE_PORT: z.coerce.number().int().min(1).max(65535).default(7701),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  NEXUS_ALLOWED_ORIGINS: z.string().optional(),
  NEXUS_SESSION_IDLE_S: z.coerce.number().int().positive().default(12 * 3600),
  NEXUS_SESSION_ABSOLUTE_S: z.coerce.number().int().positive().default(7 * 24 * 3600),
  NEXUS_DEV_SCRIPTED_PROVIDER: z.enum(["0", "1"]).default("0"),
  /** Optional OTLP/HTTP trace export (ADR-0004). Off unless set. */
  NEXUS_OTLP_ENDPOINT: z.string().min(1).optional(),
  NEXUS_OTLP_HEADERS: z.string().optional(),
  NEXUS_LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export interface NexusConfig {
  readonly dataDir: string;
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly webPort: number;
  readonly databaseUrl: string;
  readonly redisUrl: string;
  /** Exact `Origin` values accepted (scheme + host + port), loopback only. */
  readonly allowedOrigins: readonly string[];
  /** Exact `Host` header values accepted. */
  readonly allowedHosts: readonly string[];
  readonly sessionIdleS: number;
  readonly sessionAbsoluteS: number;
  readonly scriptedProvider: boolean;
  readonly logLevel: string;
  /** Present only when the operator configured an OTLP destination; the headers may hold a credential and are never logged. */
  readonly otlp?: { readonly endpoint: string; readonly headers: Readonly<Record<string, string>> };
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

/** Parses an origin and requires a loopback host (constitution Principle I: loopback-only exposure). */
export function parseLoopbackOrigin(raw: string): { origin: string; host: string } {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`Invalid origin in NEXUS_ALLOWED_ORIGINS: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new ConfigError(`Origin must be http(s): ${raw}`);
  if (!LOOPBACK_HOSTS.has(url.hostname)) throw new ConfigError(`Origin must be loopback (127.0.0.1, localhost): ${raw}`);
  return { origin: url.origin, host: url.host };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): NexusConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`Invalid configuration: ${issues}`);
  }
  const e = parsed.data;
  const dataRaw = expandHome(e.NEXUS_DATA ?? "~/.local/share/nexus");
  const dataDir = isAbsolute(dataRaw) ? dataRaw : resolve(dataRaw);

  const originList =
    e.NEXUS_ALLOWED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean) ?? [
      `http://127.0.0.1:${String(e.NEXUS_WEB_PORT)}`,
      `http://localhost:${String(e.NEXUS_WEB_PORT)}`,
      `http://127.0.0.1:${String(e.NEXUS_CONTROL_PLANE_PORT)}`,
      `http://localhost:${String(e.NEXUS_CONTROL_PLANE_PORT)}`,
    ];
  const parsedOrigins = originList.map(parseLoopbackOrigin);
  let otlp: NexusConfig["otlp"];
  try {
    if (e.NEXUS_OTLP_ENDPOINT) otlp = { endpoint: resolveOtlpEndpoint(e.NEXUS_OTLP_ENDPOINT), headers: parseOtlpHeaders(e.NEXUS_OTLP_HEADERS) };
  } catch (err) {
    throw new ConfigError(err instanceof Error ? err.message : "Invalid OTLP configuration");
  }

  return {
    dataDir,
    host: "127.0.0.1",
    port: e.NEXUS_CONTROL_PLANE_PORT,
    webPort: e.NEXUS_WEB_PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    allowedOrigins: [...new Set(parsedOrigins.map((o) => o.origin))],
    allowedHosts: [...new Set(parsedOrigins.map((o) => o.host))],
    sessionIdleS: e.NEXUS_SESSION_IDLE_S,
    sessionAbsoluteS: e.NEXUS_SESSION_ABSOLUTE_S,
    scriptedProvider: e.NEXUS_DEV_SCRIPTED_PROVIDER === "1",
    logLevel: e.NEXUS_LOG_LEVEL,
    ...(otlp ? { otlp } : {}),
  };
}

export const CONFIG = Symbol("NEXUS_CONFIG");
