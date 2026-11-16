import { execFile } from "node:child_process";
import { createServer, type Server } from "node:net";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { containerName, networkName } from "../../apps/environment-runtime/src/docker/spec.js";
import { ensureFakeImage, FAKE_IMAGE, startTestRuntime, type TestRuntime } from "../../apps/environment-runtime/test/helpers/runtime-harness.js";

const sh = promisify(execFile);
let t: TestRuntime;
let hostServer: Server;
let hostPort: number;
let envA: string;
let envB: string;
let ipA: string;
let ipB: string;
let gateway: string;
let coreIp: string;

/** A blocked connection ends in a timeout or a network error: never "OPEN", and never an exec failure that would hide a broken probe. */
const BLOCKED = /^(TIMEOUT|ERR \w+)$/;
const CORE_NET = "nexus-core-t122";
const CORE = "nexus-core-t122-svc";

/** TCP connect attempt from INSIDE a container (as the unprivileged desktop user would). Resolves "OPEN" or the failure. */
async function probe(fromEnv: string, host: string, port: number): Promise<string> {
  const script = `const s=require("net").connect({host:process.argv[1],port:+process.argv[2],timeout:3000});s.on("connect",()=>{console.log("OPEN");process.exit(0)});s.on("timeout",()=>{console.log("TIMEOUT");process.exit(1)});s.on("error",e=>{console.log("ERR "+e.code);process.exit(1)});`;
  try {
    return (await sh("docker", ["exec", containerName(fromEnv), "node", "-e", script, host, String(port)])).stdout.trim();
  } catch (e) {
    return ((e as { stdout?: string }).stdout ?? "exec failed").trim();
  }
}

async function ip(env: string): Promise<string> {
  const out = await sh("docker", ["inspect", "-f", `{{(index .NetworkSettings.Networks "${networkName(env)}").IPAddress}}`, containerName(env)]);
  return out.stdout.trim();
}

beforeAll(async () => {
  await ensureFakeImage();
  t = await startTestRuntime();
  // a "NEXUS core service": bound to host loopback only, like Postgres/Redis/the control plane (S4)
  hostServer = createServer((s) => s.end());
  await new Promise<void>((r) => hostServer.listen(0, "127.0.0.1", r));
  hostPort = (hostServer.address() as { port: number }).port;
  // stand-in for the `nexus-core` compose network: a service on a different bridge
  await sh("docker", ["network", "create", CORE_NET]);
  await sh("docker", ["run", "-d", "--name", CORE, "--network", CORE_NET, FAKE_IMAGE, "node", "-e", 'require("net").createServer(s=>s.end()).listen(7000,"0.0.0.0")']);
  coreIp = (await sh("docker", ["inspect", "-f", `{{(index .NetworkSettings.Networks "${CORE_NET}").IPAddress}}`, CORE])).stdout.trim();

  const a = await t.createEnv();
  const b = await t.createEnv();
  envA = a.id;
  envB = b.id;
  expect((await t.api("POST", `/environments/${envA}/start`)).status).toBe(200);
  expect((await t.api("POST", `/environments/${envB}/start`)).status).toBe(200);
  ipA = await ip(envA);
  ipB = await ip(envB);
  gateway = (await sh("docker", ["network", "inspect", "-f", "{{(index .IPAM.Config 0).Gateway}}", networkName(envA)])).stdout.trim();
});

afterAll(async () => {
  hostServer?.close();
  await sh("docker", ["rm", "-f", CORE]).catch(() => undefined);
  await sh("docker", ["network", "rm", CORE_NET]).catch(() => undefined);
  await (t as TestRuntime | undefined)?.stop();
});

describe("a desktop container cannot reach NEXUS, other environments or the Docker socket (SC-006 / FR isolation)", () => {
  it("positive control: the probe itself works (own env-agent port is reachable from inside)", async () => {
    expect(await probe(envA, ipA, 7801)).toBe("OPEN");
  });

  it("cannot reach a NEXUS service bound to host loopback, via the bridge gateway", async () => {
    expect(gateway).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
    expect(await probe(envA, gateway, hostPort)).toMatch(BLOCKED);
  });

  it("cannot reach another environment (its own bridge) by IP", async () => {
    expect(ipB).not.toBe("");
    expect(await probe(envA, ipB, 7801)).toMatch(BLOCKED);
    expect(await probe(envB, ipA, 7801)).toMatch(BLOCKED);
  });

  it("cannot reach the core compose network by IP", async () => {
    expect(await probe(envA, coreIp, 7000)).toMatch(BLOCKED);
  });

  it("has no Docker socket and no host mounts, and publishes no ports", async () => {
    for (const sock of ["/var/run/docker.sock", "/run/docker.sock"]) {
      await expect(sh("docker", ["exec", containerName(envA), "test", "-e", sock])).rejects.toBeTruthy();
    }
    const c = await t.docker.getContainer(containerName(envA)).inspect();
    expect(c.Mounts.map((m) => m.Type)).toEqual(["volume"]);
    expect(c.NetworkSettings.Ports ?? {}).toEqual({});
  });
});

describe("the runtime API offers no way to weaken a container", () => {
  const VALID = { templateKey: "test-desktop", cpuCores: 1, memoryMb: 2048, secrets: { envAgentToken: "a".repeat(20), streamPassword: "b".repeat(16), streamMasterToken: "c".repeat(20) } };
  const FORBIDDEN: Record<string, unknown>[] = [
    { binds: ["/:/host"] },
    { Binds: ["/var/run/docker.sock:/var/run/docker.sock"] },
    { mounts: [{ Type: "bind", Source: "/", Target: "/host" }] },
    { ports: { "3000/tcp": [{ HostPort: "3000" }] } },
    { PortBindings: { "7801/tcp": [{ HostPort: "7801" }] } },
    { publishAllPorts: true },
    { networkMode: "host" },
    { networks: ["bridge", "nexus-core"] },
    { privileged: true },
    { capAdd: ["SYS_ADMIN"] },
    { securityOpt: ["seccomp=unconfined"] },
    { devices: ["/dev/kvm"] },
    { pidMode: "host" },
    { user: "root" },
    { image: "alpine" },
    { cmd: ["sh"] },
    { env: ["X=1"] },
    { HostConfig: { Privileged: true } },
  ];

  it.each(FORBIDDEN.map((extra) => [Object.keys(extra)[0] ?? "?", extra] as const))("rejects the extra field %s and creates nothing", async (_name, extra) => {
    const { id, res } = await t.createEnv({ ...VALID, ...extra });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
    expect((await t.api("GET", `/environments/${id}/status`)).body).toEqual({ state: "missing" });
    await expect(t.docker.getNetwork(networkName(id)).inspect()).rejects.toMatchObject({ statusCode: 404 });
  });

  it("has no route to modify, exec into, or re-configure an environment, or to touch networks/volumes", async () => {
    for (const [m, p] of [
      ["PATCH", `/environments/${envA}`],
      ["PUT", `/environments/${envA}`],
      ["POST", `/environments/${envA}/exec`],
      ["POST", `/environments/${envA}/mounts`],
      ["POST", `/environments/${envA}/ports`],
      ["POST", `/environments/${envA}/networks`],
      ["GET", "/networks"],
      ["POST", "/networks"],
      ["GET", "/volumes"],
      ["POST", "/containers"],
      ["GET", "/docker.sock"],
    ] as const) {
      const r = await t.api(m, p, {});
      expect(r.status, `${m} ${p}`).toBe(404);
    }
    // the running environment is untouched
    expect((await t.api("GET", `/environments/${envA}/status`)).body).toMatchObject({ state: "running" });
  });
});
