import { execFileSync, spawn } from "node:child_process";
import { E2E_ENV, REPO_ROOT } from "./env.ts";

const docker = (...args: string[]): string => {
  try {
    return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
};
const managedContainers = (): string[] => docker("ps", "-aq", "--filter", "label=nexus.managed=true").split("\n").filter(Boolean);

/** Removes only what THIS run created (containers, network, volume of new environments); a dev stack on the same host stays untouched. */
function removeCreatedSince(before: ReadonlySet<string>): void {
  for (const id of managedContainers().filter((c) => !before.has(c))) {
    const envId = docker("inspect", "-f", '{{ index .Config.Labels "nexus.environment" }}', id);
    docker("rm", "-f", "-v", id);
    if (!envId) continue;
    for (const net of docker("network", "ls", "-q", "--filter", `label=nexus.environment=${envId}`).split("\n").filter(Boolean)) docker("network", "rm", net);
    for (const vol of docker("volume", "ls", "-q", "--filter", `label=nexus.environment=${envId}`).split("\n").filter(Boolean)) docker("volume", "rm", "-f", vol);
  }
}

const start = (pkg: string): ReturnType<typeof spawn> => {
  const child = spawn("pnpm", ["--filter", pkg, "dev"], { cwd: REPO_ROOT, env: { ...process.env, ...E2E_ENV }, stdio: "ignore", detached: true });
  child.unref();
  return child;
};
const stop = (child: ReturnType<typeof spawn>): void => {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    /* already gone */
  }
};

/** The agent runtime, the environment runtime and the host bridge have no inbound HTTP port, so they cannot be `webServer`s; start them here and stop them on teardown. */
export default function globalSetup(): () => void {
  const before = new Set(managedContainers());
  const children = [start("@nexus/agent-runtime"), start("@nexus/environment-runtime"), start("@nexus/host-bridge")];
  return () => {
    for (const c of children) stop(c);
    removeCreatedSince(before);
  };
}
