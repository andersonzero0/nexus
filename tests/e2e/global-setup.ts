import { spawn } from "node:child_process";
import { E2E_ENV, REPO_ROOT } from "./env.ts";

/** The agent runtime has no inbound port, so it cannot be a `webServer`; start it here and stop it on teardown. */
export default function globalSetup(): () => void {
  const child = spawn("pnpm", ["--filter", "@nexus/agent-runtime", "dev"], { cwd: REPO_ROOT, env: { ...process.env, ...E2E_ENV }, stdio: "ignore", detached: true });
  child.unref();
  return () => {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        /* already gone */
      }
    }
  };
}
