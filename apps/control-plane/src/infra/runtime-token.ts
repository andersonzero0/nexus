import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { RUNTIME_TOKEN_RELATIVE } from "@nexus/contracts";

export const RUNTIME_SERVICE_TOKEN = Symbol("NEXUS_RUNTIME_SERVICE_TOKEN");

/**
 * The shared secret that lets the agent runtime call `claim`. It lives only in a 0600 file under `$NEXUS_DATA`
 * (readable by the same OS user), never in an env var, a job payload or a log.
 */
export function loadOrCreateRuntimeServiceToken(dataDir: string): string {
  const path = join(dataDir, RUNTIME_TOKEN_RELATIVE);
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
