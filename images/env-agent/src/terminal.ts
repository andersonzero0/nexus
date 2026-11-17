import { spawn } from "node:child_process";
import { TERMINAL_MAX_OUTPUT_BYTES, TerminalExecRequestSchema, type TerminalExecResult } from "@nexus/contracts";
import { HttpError } from "./errors.js";
import type { Workspace } from "./fs.js";

/**
 * The environment's terminal. Restrictions (T199):
 *  - NO shell: `command` is argv[0] and `args` are passed as an array, so nothing is re-interpreted (`;`, `&&`, `$()`).
 *  - the working directory goes through the same confinement as the files (relative, no `..`, no symlinks);
 *  - a scrubbed environment: the child never sees the env-agent's own variables (its bearer token, Selkies secrets);
 *  - hard timeout that kills the whole process group, and stdout/stderr capped (excess is drained and dropped).
 * What it does NOT do is sandbox the command: it runs as the desktop user inside the already isolated container,
 * so the container (no socket, own network, dropped capabilities) is the boundary, not this file.
 */
const BASE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export function scrubbedEnv(display: string, home: string): NodeJS.ProcessEnv {
  return { PATH: BASE_PATH, HOME: home, USER: "abc", LANG: "C.UTF-8", DISPLAY: display, TERM: "dumb" };
}

export async function execInWorkspace(ws: Workspace, display: string, raw: unknown): Promise<TerminalExecResult> {
  const req = TerminalExecRequestSchema.parse(raw);
  if (req.command.includes("\0") || req.args.some((a) => a.includes("\0"))) throw new HttpError(400, "INVALID_COMMAND", "command and arguments must not contain NUL bytes");
  const cwd = await ws.resolveDirectory(req.cwd);
  const started = Date.now();
  return new Promise<TerminalExecResult>((resolve, reject) => {
    const child = spawn(req.command, req.args, { cwd, env: scrubbedEnv(display, cwd), stdio: ["ignore", "pipe", "pipe"], detached: true, shell: false });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    const take = (chunks: Buffer[], size: number, c: Buffer): number => {
      const room = TERMINAL_MAX_OUTPUT_BYTES - size;
      if (room <= 0) {
        truncated = true;
        return size;
      }
      if (c.length > room) {
        chunks.push(c.subarray(0, room));
        truncated = true;
        return size + room;
      }
      chunks.push(c);
      return size + c.length;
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
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, req.timeoutS * 1000);
    child.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      reject(e.code === "ENOENT" ? new HttpError(404, "COMMAND_NOT_FOUND", `command not found: ${req.command.slice(0, 200)}`) : new HttpError(500, "SPAWN_FAILED", "the command could not be started"));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      killGroup(); // a backgrounded grandchild must not outlive the call
      if (settled) return;
      settled = true;
      resolve({ exitCode: code, signal, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8"), truncated, timedOut, durationMs: Date.now() - started });
    });
  });
}
