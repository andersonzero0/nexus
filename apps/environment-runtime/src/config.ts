import { homedir } from "node:os";
import { join } from "node:path";
import { ENV_RUNTIME_SOCKET_RELATIVE, ENV_RUNTIME_TOKEN_RELATIVE } from "@nexus/contracts";

export interface RuntimeConfig {
  readonly dataDir: string;
  readonly socketPath: string;
  readonly tokenPath: string;
  /** Repository root, used by the default image builder (`images/<template>/build.sh`). */
  readonly repoRoot: string;
  /** How long `start` waits for the env-agent `/health` (contract: 90 s). */
  readonly healthTimeoutMs: number;
  /** CPU/memory kept free for NEXUS itself and the host. */
  readonly hostReserveMemoryMb: number;
}

/** `.env` values are not shell-expanded, so `NEXUS_DATA=~/...` arrives with a literal `~`. */
function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

export function loadRuntimeConfig(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const raw = env["NEXUS_DATA"];
  if (!raw) throw new Error("NEXUS_DATA must be set");
  const dataDir = expandHome(raw);
  return {
    dataDir,
    socketPath: join(dataDir, ENV_RUNTIME_SOCKET_RELATIVE),
    tokenPath: join(dataDir, ENV_RUNTIME_TOKEN_RELATIVE),
    repoRoot: env["NEXUS_REPO_ROOT"] ?? process.cwd(),
    healthTimeoutMs: Number(env["NEXUS_ENV_HEALTH_TIMEOUT_MS"] ?? 90_000),
    hostReserveMemoryMb: Number(env["NEXUS_HOST_RESERVE_MEMORY_MB"] ?? 1024),
  };
}
