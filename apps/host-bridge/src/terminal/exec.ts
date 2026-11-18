import { spawn } from "node:child_process";
import { BridgeTerminalExecRequestSchema, TERMINAL_MAX_OUTPUT_BYTES, type BridgeCapability, type BridgeTerminalExecResult } from "@nexus/contracts";
import { ConfinementError, commandAllowed, resolveAllowedCwd } from "@nexus/domain";
import { BridgeError } from "../errors.js";

export type TerminalCapability = Extract<BridgeCapability, { type: "host_terminal" }>;

const BASE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * Restricted host terminal (research R16, FR-031/FR-032):
 *  - the command must be one of the enabled executables (exact absolute path) and its arguments must match that entry's
 *    pattern; NO shell is involved, so `;`, `&&`, `$()` and globbing are inert;
 *  - the working directory must be one of the enabled directories (or below one), after resolving links;
 *  - a scrubbed environment (the bridge's own variables, which hold its data directory, never reach the child);
 *  - a hard timeout that kills the whole process group, output capped, and the command is killed at once when the
 *    capability is revoked.
 */
export async function execOnHost(cap: TerminalCapability, raw: unknown, signal: AbortSignal): Promise<BridgeTerminalExecResult> {
  const req = BridgeTerminalExecRequestSchema.parse(raw);
  if (req.args.some((a) => a.includes("\0"))) throw new BridgeError("VALIDATION_FAILED", "arguments must not contain NUL bytes");
  if (!req.command.startsWith("/") || req.command.includes("\0") || !commandAllowed({ command: req.command, args: req.args }, cap.config.allowedCommands)) {
    throw new BridgeError("HOST_COMMAND_NOT_ALLOWED", "this command (or its arguments) is not on the list enabled for this terminal");
  }
  let cwd: string;
  try {
    cwd = await resolveAllowedCwd(cap.config.allowedCwds, req.cwd);
  } catch (e) {
    if (e instanceof ConfinementError) throw new BridgeError(e.code, e.message);
    throw e;
  }
  const timeoutS = Math.min(req.timeoutS, cap.config.timeoutS);
  const started = Date.now();
  return new Promise<BridgeTerminalExecResult>((resolve, reject) => {
    const child = spawn(req.command, req.args, { cwd, env: { PATH: BASE_PATH, HOME: cwd, LANG: "C.UTF-8", TERM: "dumb" }, stdio: ["ignore", "pipe", "pipe"], detached: true, shell: false });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let why: "timeout" | "revoked" | undefined;
    let settled = false;
    const take = (chunks: Buffer[], size: number, c: Buffer): number => {
      const room = TERMINAL_MAX_OUTPUT_BYTES - size;
      if (room <= 0) {
        truncated = true;
        return size;
      }
      chunks.push(c.length > room ? c.subarray(0, room) : c);
      if (c.length > room) truncated = true;
      return size + Math.min(c.length, room);
    };
    child.stdout.on("data", (c: Buffer) => { outBytes = take(out, outBytes, c); });
    child.stderr.on("data", (c: Buffer) => { errBytes = take(err, errBytes, c); });
    const killGroup = (): void => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const onAbort = (): void => {
      why = "revoked";
      killGroup();
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => {
      why = "timeout";
      killGroup();
    }, timeoutS * 1000);
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    child.on("error", (e: NodeJS.ErrnoException) => {
      done();
      if (settled) return;
      settled = true;
      reject(new BridgeError("HOST_COMMAND_FAILED_TO_START", e.code === "ENOENT" ? "the command does not exist on this machine" : "the command could not be started"));
    });
    child.on("close", (code, sig) => {
      done();
      killGroup(); // a backgrounded grandchild must not outlive the call
      if (settled) return;
      settled = true;
      if (why === "revoked") {
        reject(new BridgeError("HOST_CAPABILITY_DISABLED", "the host terminal was revoked while the command ran; the command was killed"));
        return;
      }
      if (why === "timeout") {
        reject(new BridgeError("HOST_TIMEOUT", `the command did not finish within ${String(timeoutS)} s and was killed`));
        return;
      }
      resolve({ exitCode: code, signal: sig, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), truncated, durationMs: Date.now() - started });
    });
  });
}
