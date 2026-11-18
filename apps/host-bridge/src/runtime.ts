import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { startApiServer } from "./api/server.js";
import { CapabilityStore } from "./capabilities.js";
import type { BridgeConfig } from "./config.js";

/** The bearer token only the control plane may use. Lives in a 0600 file under `$NEXUS_DATA` (never an env var or a log line). */
export function loadOrCreateBridgeToken(path: string): string {
  if (existsSync(path)) {
    const t = readFileSync(path, "utf8").trim();
    if (t.length >= 32) return t;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  chmodSync(path, 0o600);
  return token;
}

export interface RunningBridge {
  readonly socketPath: string;
  readonly token: string;
  readonly store: CapabilityStore;
  close(): Promise<void>;
}

/** Starts with an EMPTY capability set: nothing on the host is reachable until the control plane pushes what the user enabled. */
export async function startHostBridge(config: BridgeConfig): Promise<RunningBridge> {
  const token = loadOrCreateBridgeToken(config.tokenPath);
  const store = new CapabilityStore();
  const api = await startApiServer({ socketPath: config.socketPath, token, store });
  return { socketPath: config.socketPath, token, store, close: () => api.close() };
}
