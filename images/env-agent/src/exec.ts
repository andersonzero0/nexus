import { spawn } from "node:child_process";

export interface RunResult {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}
export interface RunOptions {
  readonly input?: Buffer;
  readonly timeoutMs?: number;
}
/** Runs a program with an argv array. Never a shell: arguments cannot be re-interpreted. */
export type CommandRunner = (command: string, args: readonly string[], options?: RunOptions) => Promise<RunResult>;

const MAX_STDOUT_BYTES = 32 * 1024 * 1024;

export function createSpawnRunner(env: NodeJS.ProcessEnv): CommandRunner {
  return (command, args, options = {}) =>
    new Promise<RunResult>((resolve, reject) => {
      const child = spawn(command, [...args], { env, stdio: ["pipe", "pipe", "pipe"] });
      const out: Buffer[] = [];
      let outBytes = 0;
      let err = "";
      let settled = false;
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        if (!settled) {
          settled = true;
          reject(new Error(`${command} timed out after ${String(options.timeoutMs ?? 0)} ms`));
        }
      }, options.timeoutMs ?? 30_000);
      child.stdout.on("data", (c: Buffer) => {
        outBytes += c.length;
        if (outBytes > MAX_STDOUT_BYTES) child.kill("SIGKILL");
        else out.push(c);
      });
      child.stderr.on("data", (c: Buffer) => {
        if (err.length < 4096) err += c.toString("utf8");
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(e);
        }
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err });
        }
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(options.input);
    });
}
