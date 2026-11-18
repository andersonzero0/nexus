import { join } from "node:path";
import { HOST_BRIDGE_SOCKET_RELATIVE, HOST_BRIDGE_TOKEN_RELATIVE } from "@nexus/contracts";

export interface BridgeConfig {
  readonly dataDir: string;
  readonly socketPath: string;
  readonly tokenPath: string;
}

export function loadBridgeConfig(env: NodeJS.ProcessEnv = process.env): BridgeConfig {
  const dataDir = env["NEXUS_DATA"];
  if (!dataDir) throw new Error("NEXUS_DATA must be set");
  return { dataDir, socketPath: join(dataDir, HOST_BRIDGE_SOCKET_RELATIVE), tokenPath: join(dataDir, HOST_BRIDGE_TOKEN_RELATIVE) };
}
