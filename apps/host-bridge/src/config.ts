import { homedir } from "node:os";
import { join } from "node:path";
import { HOST_BRIDGE_SOCKET_RELATIVE, HOST_BRIDGE_TOKEN_RELATIVE } from "@nexus/contracts";

export interface BridgeConfig {
  readonly dataDir: string;
  readonly socketPath: string;
  readonly tokenPath: string;
}

/** `.env` values are not shell-expanded, so `NEXUS_DATA=~/...` arrives with a literal `~`. */
function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

export function loadBridgeConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const raw = env["NEXUS_DATA"];
  if (!raw) throw new Error("NEXUS_DATA must be set");
  const dataDir = expandHome(raw);
  return { dataDir, socketPath: join(dataDir, HOST_BRIDGE_SOCKET_RELATIVE), tokenPath: join(dataDir, HOST_BRIDGE_TOKEN_RELATIVE) };
}
