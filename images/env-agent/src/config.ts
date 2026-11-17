import { ENV_WORKSPACE_ROOT } from "@nexus/contracts";

export interface EnvAgentConfig {
  /** Bearer token every request must carry (`EnvironmentCreate.secrets.envAgentToken`). */
  readonly token: string;
  readonly host: string;
  readonly port: number;
  /** X display of the Selkies session, e.g. `:1`. */
  readonly display: string;
  /** Chromium CDP endpoint. Always loopback: the agent is the only way to reach it. */
  readonly cdpHost: string;
  readonly cdpPort: number;
  readonly chromiumPath: string;
  readonly chromiumFlags: readonly string[];
  readonly userDataDir: string;
  /** The only directory the `/fs/*` and `/terminal/exec` endpoints can reach (`ENV_WORKSPACE_ROOT` in production). */
  readonly workspaceRoot: string;
}

const MIN_TOKEN_CHARS = 16;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): EnvAgentConfig {
  const token = env["NEXUS_ENV_AGENT_TOKEN"] ?? "";
  if (token.length < MIN_TOKEN_CHARS) throw new Error(`NEXUS_ENV_AGENT_TOKEN must be set (at least ${String(MIN_TOKEN_CHARS)} characters)`);
  const port = Number(env["NEXUS_ENV_AGENT_PORT"] ?? 7801);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("NEXUS_ENV_AGENT_PORT must be a TCP port");
  const cdpPort = Number(env["NEXUS_CDP_PORT"] ?? 9222);
  if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535) throw new Error("NEXUS_CDP_PORT must be a TCP port");
  return {
    token,
    host: env["NEXUS_ENV_AGENT_HOST"] ?? "0.0.0.0",
    port,
    display: env["DISPLAY"] ?? ":1",
    cdpHost: "127.0.0.1",
    cdpPort,
    chromiumPath: env["NEXUS_CHROMIUM_PATH"] ?? "/usr/bin/chromium",
    chromiumFlags: (env["CHROMIUM_FLAGS"] ?? "").split(/\s+/).filter((f) => f.length > 0),
    userDataDir: env["NEXUS_CHROMIUM_USER_DATA_DIR"] ?? "/config/.chromium",
    workspaceRoot: env["NEXUS_WORKSPACE_ROOT"] ?? ENV_WORKSPACE_ROOT,
  };
}
