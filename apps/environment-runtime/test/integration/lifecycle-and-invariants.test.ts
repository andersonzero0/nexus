import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { CapacityInsufficientSchema, RuntimeCapacitySchema, RuntimeCreatedSchema, RuntimeStatusSchema } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CONTAINER_CAPS_ADD, PIDS_LIMIT, SHM_BYTES, containerName, networkName, volumeName } from "../../src/docker/spec.js";
import { ensureFakeImage, fixedHost, FAKE_IMAGE, MISSING_IMAGE, secrets, startTestRuntime, TEMPLATE_MISSING, TEMPLATE_READY, type TestRuntime } from "../helpers/runtime-harness.js";

const sh = promisify(execFile);
let t: TestRuntime;

beforeAll(async () => {
  await ensureFakeImage();
  t = await startTestRuntime();
});
afterAll(async () => {
  await (t as TestRuntime | undefined)?.stop();
});

const exec = async (id: string, ...cmd: string[]): Promise<{ code: number; out: string }> => {
  try {
    const r = await sh("docker", ["exec", containerName(id), ...cmd]);
    return { code: 0, out: r.stdout };
  } catch (e) {
    const err = e as { code?: number; stdout?: string };
    return { code: err.code ?? 1, out: err.stdout ?? "" };
  }
};

describe("authentication and transport", () => {
  it("serves on a Unix socket with mode 0600", () => {
    expect(statSync(t.runtime.socketPath).mode & 0o777).toBe(0o600);
  });
  it("rejects missing and wrong bearer tokens on every route", async () => {
    for (const [m, p] of [["GET", "/capacity"], ["POST", "/environments"], ["GET", `/environments/${randomUUID()}/status`], ["GET", "/events"]] as const) {
      expect((await t.api(m, p, undefined, null)).status, `${m} ${p}`).toBe(401);
      expect((await t.api(m, p, undefined, "x".repeat(43))).status, `${m} ${p} wrong`).toBe(401);
    }
  });
});

describe("template images", () => {
  it("reports ready for a built image (with its digest) and missing for an absent one", async () => {
    expect((await t.api("GET", `/templates/${TEMPLATE_READY}/image`)).body).toMatchObject({ status: "ready", digest: expect.stringMatching(/^sha256:/) as unknown });
    expect((await t.api("GET", `/templates/${TEMPLATE_MISSING}/image`)).body).toEqual({ status: "missing" });
    expect((await t.api("GET", "/templates/nope/image")).status).toBe(404);
  });

  it("prepare answers 202, reports building, emits image_progress and ends ready", async () => {
    const built = await startTestRuntime({
      imageBuilder: async (_def, onProgress) => {
        onProgress("step 1/2");
        await sh("docker", ["tag", FAKE_IMAGE, MISSING_IMAGE]);
        onProgress("step 2/2");
        await new Promise((r) => setTimeout(r, 300));
      },
    });
    try {
      await sh("docker", ["rmi", MISSING_IMAGE]).catch(() => undefined);
      expect((await built.api("POST", `/templates/${TEMPLATE_MISSING}/image/prepare`)).status).toBe(202);
      expect((await built.api("GET", `/templates/${TEMPLATE_MISSING}/image`)).body).toEqual({ status: "building" });
      await expect.poll(async () => (await built.api("GET", `/templates/${TEMPLATE_MISSING}/image`)).body["status"], { timeout: 15_000 }).toBe("ready");
      const kinds = built.events.filter((e) => e.kind === "image_progress").map((e) => e.detail?.["status"]);
      expect(kinds[0]).toBe("building");
      expect(kinds.at(-1)).toBe("ready");
      expect(built.events.some((e) => e.detail?.["line"] === "step 1/2")).toBe(true);
    } finally {
      await built.stop();
      await sh("docker", ["rmi", MISSING_IMAGE]).catch(() => undefined);
    }
  });

  it("a failed build is reported as failed with its reason", async () => {
    const failing = await startTestRuntime({ imageBuilder: () => Promise.reject(new Error("boom: no space left")) });
    try {
      await sh("docker", ["rmi", MISSING_IMAGE]).catch(() => undefined);
      await failing.api("POST", `/templates/${TEMPLATE_MISSING}/image/prepare`);
      await expect.poll(async () => (await failing.api("GET", `/templates/${TEMPLATE_MISSING}/image`)).body, { timeout: 5000 }).toEqual({ status: "failed", error: "boom: no space left" });
    } finally {
      await failing.stop();
    }
  });

  it("create answers 424 TEMPLATE_UNAVAILABLE for an unknown template or a missing image", async () => {
    for (const templateKey of ["nope", TEMPLATE_MISSING]) {
      const { id, res } = await t.createEnv({ templateKey });
      expect(res.status, templateKey).toBe(424);
      expect(res.body).toMatchObject({ error: { code: "TEMPLATE_UNAVAILABLE" } });
      expect((await t.api("GET", `/environments/${id}/status`)).body).toEqual({ state: "missing" });
    }
  });
});

describe("lifecycle: create → start → stop → start → restart → delete", () => {
  it("runs the whole cycle against real Docker and cleans up network and volume", async () => {
    const { id, res } = await t.createEnv();
    expect(res.status).toBe(201);
    const created = RuntimeCreatedSchema.parse(res.body);
    expect(created.containerId).toMatch(/^[0-9a-f]{64}$/);

    expect(RuntimeStatusSchema.parse((await t.api("GET", `/environments/${id}/status`)).body).state).toBe("created");

    const started = await t.api<{ endpoints: { envAgentUrl: string; streamUrl: string } }>("POST", `/environments/${id}/start`);
    expect(started.status).toBe(200);
    expect(started.body.endpoints.envAgentUrl).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:7801$/);
    expect(started.body.endpoints.streamUrl).toMatch(/^http:\/\/\d+\.\d+\.\d+\.\d+:3000$/);
    expect((await t.api("GET", `/environments/${id}/status`)).body).toMatchObject({ state: "running" });

    const stats = await t.api<{ cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; at: string }>("GET", `/environments/${id}/stats`);
    expect(stats.status).toBe(200);
    expect(stats.body.memoryLimitBytes).toBe(2048 * 1024 * 1024);

    const logs = await t.api<{ lines: string[] }>("GET", `/environments/${id}/logs?tail=50`);
    expect(logs.body.lines.join("\n")).toContain("fake env-agent listening");

    expect((await t.api("POST", `/environments/${id}/stop`, { timeoutS: 5 })).status).toBe(204);
    expect((await t.api("GET", `/environments/${id}/status`)).body).toMatchObject({ state: "exited" });
    expect((await t.api("GET", `/environments/${id}/stats`)).status).toBe(409);

    expect((await t.api("POST", `/environments/${id}/start`)).status).toBe(200);
    expect((await t.api("POST", `/environments/${id}/restart`)).status).toBe(200);
    expect((await t.api("GET", `/environments/${id}/status`)).body).toMatchObject({ state: "running" });

    expect((await t.api("DELETE", `/environments/${id}`)).status).toBe(204);
    expect((await t.api("GET", `/environments/${id}/status`)).body).toEqual({ state: "missing" });
    await expect(t.docker.getNetwork(networkName(id)).inspect()).rejects.toMatchObject({ statusCode: 404 });
    await expect(t.docker.getVolume(volumeName(id)).inspect()).rejects.toMatchObject({ statusCode: 404 });
    expect((await t.api("DELETE", `/environments/${id}`)).status).toBe(204); // idempotent
  });

  it("rejects a duplicate id with 409 ALREADY_EXISTS and unknown ids with 404", async () => {
    const { id, res } = await t.createEnv();
    expect(res.status).toBe(201);
    const dup = await t.createEnv({ id });
    expect(dup.res.status).toBe(409);
    expect(dup.res.body).toMatchObject({ error: { code: "ALREADY_EXISTS" } });
    expect((await t.api("POST", `/environments/${randomUUID()}/start`)).status).toBe(404);
    expect((await t.api("POST", `/environments/${randomUUID()}/stop`)).status).toBe(404);
  });

  it("validates input: bad ids, params outside the template bounds, disallowed resolutions", async () => {
    expect((await t.api("POST", `/environments/not-a-uuid/start`)).status).toBe(400);
    for (const over of [{ cpuCores: 0.5 }, { cpuCores: 9 }, { memoryMb: 1024 }, { memoryMb: 20000 }, { resolution: { width: 800, height: 600 } }]) {
      const { res } = await t.createEnv(over);
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    expect((await t.createEnv({ secrets: { envAgentToken: "short", streamPassword: "x", streamMasterToken: "y" } })).res.status).toBe(400);
  });
});

describe("recreate (new CPU/memory/resolution applied on next start)", () => {
  it("replaces a stopped container with the new limits, keeps the home volume and network, refuses a running one", async () => {
    const sec = secrets();
    const { id, res } = await t.createEnv({ cpuCores: 1, memoryMb: 2048, secrets: sec });
    expect(res.status).toBe(201);
    const first = RuntimeCreatedSchema.parse(res.body);
    expect((await t.api("POST", `/environments/${id}/start`)).status).toBe(200);
    // a marker in the home volume must survive the recreate
    await exec(id, "sh", "-c", "echo keep > /tmp/x");
    const body = { id, templateKey: TEMPLATE_READY, cpuCores: 2, memoryMb: 3072, resolution: { width: 1366, height: 768 }, secrets: sec };

    const running = await t.api("POST", `/environments/${id}/recreate`, body);
    expect(running.status).toBe(409);
    expect(running.body).toMatchObject({ error: { code: "NOT_STOPPED" } });

    expect((await t.api("POST", `/environments/${id}/stop`)).status).toBe(204);
    const created = async (): Promise<string | undefined> => ((await t.docker.getVolume(volumeName(id)).inspect()) as { CreatedAt?: string }).CreatedAt;
    const volumeBefore = await created();
    const re = await t.api("POST", `/environments/${id}/recreate`, body);
    expect(re.status).toBe(200);
    const second = RuntimeCreatedSchema.parse(re.body);
    expect(second.containerId).not.toBe(first.containerId);
    expect(second.networkId).toBe(first.networkId);
    expect(await created()).toBe(volumeBefore);

    const inspected = await t.docker.getContainer(containerName(id)).inspect();
    expect(inspected.HostConfig.NanoCpus).toBe(2e9);
    expect(inspected.HostConfig.Memory).toBe(3072 * 1024 * 1024);
    expect(inspected.Config.Env).toEqual(expect.arrayContaining(["SELKIES_MANUAL_WIDTH=1366", "SELKIES_MANUAL_HEIGHT=768"]));
    expect(inspected.HostConfig.Privileged).toBe(false);
    expect(inspected.HostConfig.CapDrop).toEqual(["ALL"]);

    expect((await t.api("POST", `/environments/${id}/start`)).status).toBe(200);
    expect((await t.api("GET", `/environments/${id}/status`)).body).toMatchObject({ state: "running" });
  });

  it("gives a new container to an environment whose container was removed outside NEXUS, keeping network and home volume", async () => {
    const sec = secrets();
    const { id, res } = await t.createEnv({ cpuCores: 1, memoryMb: 2048, secrets: sec });
    expect(res.status).toBe(201);
    const first = RuntimeCreatedSchema.parse(res.body);
    await t.docker.getContainer(containerName(id)).remove({ force: true });
    expect((await t.api("POST", `/environments/${id}/start`)).status).toBe(404);

    const body = { id, templateKey: TEMPLATE_READY, cpuCores: 1, memoryMb: 2048, secrets: sec };
    const re = await t.api("POST", `/environments/${id}/recreate`, body);
    expect(re.status).toBe(200);
    expect(RuntimeCreatedSchema.parse(re.body).networkId).toBe(first.networkId);
    expect((await t.api("POST", `/environments/${id}/start`)).status).toBe(200);
  });

  it("validates like create: bounds, id mismatch, unknown environment", async () => {
    const sec = secrets();
    const { id } = await t.createEnv({ secrets: sec });
    const ok = { id, templateKey: TEMPLATE_READY, cpuCores: 1, memoryMb: 2048, secrets: sec };
    expect((await t.api("POST", `/environments/${id}/recreate`, { ...ok, cpuCores: 99 })).status).toBe(400);
    expect((await t.api("POST", `/environments/${id}/recreate`, { ...ok, id: randomUUID() })).status).toBe(400);
    const ghost = randomUUID();
    expect((await t.api("POST", `/environments/${ghost}/recreate`, { ...ok, id: ghost })).status).toBe(404);
  });
});

describe("container invariants (contracts/environment-runtime.md §A)", () => {
  it("every created container is hardened exactly as specified", async () => {
    const { id, res } = await t.createEnv({ cpuCores: 2, memoryMb: 3072, resolution: { width: 1366, height: 768 } });
    expect(res.status).toBe(201);
    await t.api("POST", `/environments/${id}/start`);
    const c = await t.docker.getContainer(containerName(id)).inspect();
    const hc = c.HostConfig;

    // network: own bridge, nothing published, nothing shared
    expect(Object.keys(c.NetworkSettings.Networks)).toEqual([networkName(id)]);
    const net = await t.docker.getNetwork(networkName(id)).inspect();
    expect(net.Driver).toBe("bridge");
    expect(net.Internal).toBe(false);
    expect(hc.NetworkMode).toBe(networkName(id));
    expect(hc.PortBindings ?? {}).toEqual({});
    expect(hc.PublishAllPorts).toBe(false);
    expect(c.NetworkSettings.Ports).toEqual({});

    // storage: one named volume at /config and nothing else; no Docker socket
    expect(c.Mounts).toHaveLength(1);
    expect(c.Mounts[0]).toMatchObject({ Type: "volume", Destination: "/config", Name: volumeName(id) });
    expect(hc.Binds ?? []).toEqual([]);
    expect(JSON.stringify(c.Mounts)).not.toContain("docker.sock");
    expect((await exec(id, "test", "-S", "/var/run/docker.sock")).code).not.toBe(0);

    // privileges
    expect(hc.CapDrop).toEqual(["ALL"]);
    expect([...(hc.CapAdd as string[])].sort()).toEqual([...CONTAINER_CAPS_ADD].sort());
    expect(hc.SecurityOpt).toContain("no-new-privileges");
    expect(hc.Privileged).toBe(false);
    expect(hc.Devices ?? []).toEqual([]);
    expect(hc.PidMode ?? "").toBe("");
    expect(hc.IpcMode === "" || hc.IpcMode === "private").toBe(true);
    expect(hc.UsernsMode ?? "").toBe("");
    const eff = await exec(id, "sh", "-c", "grep CapEff /proc/self/status");
    expect(eff.out.trim()).toBe("CapEff:\t00000000800000fb");

    // resources
    expect(hc.PidsLimit).toBe(PIDS_LIMIT);
    expect(hc.NanoCpus).toBe(2e9);
    expect(hc.Memory).toBe(3072 * 1024 * 1024);
    expect(hc.MemorySwap).toBe(hc.Memory);
    expect(hc.ShmSize).toBeGreaterThanOrEqual(SHM_BYTES);
    expect(hc.RestartPolicy?.Name).toBe("no");

    // labels and hardening env
    expect(c.Config.Labels["nexus.environment"]).toBe(id);
    const env = c.Config.Env;
    for (const e of ["HARDEN_DESKTOP=true", "SELKIES_ENABLE_CLIPBOARD=false", "SELKIES_FILE_TRANSFERS=none", "SELKIES_AUDIO_ENABLED=false", "SELKIES_MICROPHONE_ENABLED=false", "SELKIES_WEBCAM_ENABLED=false", "SELKIES_GAMEPAD_ENABLED=false", "CUSTOM_USER=nexus", "SELKIES_MANUAL_WIDTH=1366", "SELKIES_MANUAL_HEIGHT=768"]) expect(env, e).toContain(e);
    expect(env.some((e) => e.startsWith("SELKIES_MASTER_TOKEN="))).toBe(true);
    expect(env.some((e) => e.startsWith("PASSWORD="))).toBe(true);
    expect(env.some((e) => e.startsWith("NEXUS_ENV_AGENT_TOKEN="))).toBe(true);
  });

  it("two environments get two distinct bridges", async () => {
    const a = await t.createEnv();
    const b = await t.createEnv();
    const [na, nb] = await Promise.all([t.docker.getNetwork(networkName(a.id)).inspect(), t.docker.getNetwork(networkName(b.id)).inspect()]);
    expect(na.Id).not.toBe(nb.Id);
    expect(na.IPAM?.Config?.[0]?.Subnet).not.toBe(nb.IPAM?.Config?.[0]?.Subnet);
  });
});

describe("capacity", () => {
  // Capacity counts every NEXUS environment on the Docker host, so leftovers of the tests above must go first.
  beforeAll(async () => {
    for (const id of t.created) await t.api("DELETE", `/environments/${id}`);
    t.created.clear();
  });

  it("accounts reservations, answers 409 CAPACITY_INSUFFICIENT with requested/available, and frees capacity on stop", async () => {
    const cap = await startTestRuntime({ host: fixedHost(4, 8192) });
    try {
      const empty = RuntimeCapacitySchema.parse((await cap.api("GET", "/capacity")).body);
      expect(empty).toEqual({ cpuCoresTotal: 4, cpuCoresReserved: 0, memoryMbTotal: 8192, memoryMbAvailable: 8192, memoryMbReserved: 0 });

      const first = await cap.createEnv({ cpuCores: 2, memoryMb: 4096 });
      expect(first.res.status).toBe(201);
      expect(RuntimeCapacitySchema.parse((await cap.api("GET", "/capacity")).body)).toMatchObject({ cpuCoresReserved: 2, memoryMbReserved: 4096, memoryMbAvailable: 4096 });

      const second = await cap.createEnv({ cpuCores: 3, memoryMb: 2048 });
      expect(second.res.status).toBe(409);
      expect(second.res.body).toMatchObject({ error: { code: "CAPACITY_INSUFFICIENT" } });
      const detail = CapacityInsufficientSchema.parse((second.res.body as { error: Record<string, unknown> }).error);
      expect(detail).toEqual({ requested: { cpuCores: 3, memoryMb: 2048 }, available: { cpuCores: 2, memoryMb: 4096 } });
      expect((await cap.api("GET", `/environments/${second.id}/status`)).body).toEqual({ state: "missing" }); // nothing created

      await cap.api("POST", `/environments/${first.id}/start`);
      await cap.api("POST", `/environments/${first.id}/stop`, { timeoutS: 3 });
      expect(RuntimeCapacitySchema.parse((await cap.api("GET", "/capacity")).body)).toMatchObject({ cpuCoresReserved: 0, memoryMbReserved: 0 });
      expect((await cap.createEnv({ cpuCores: 3, memoryMb: 2048 })).res.status).toBe(201);
    } finally {
      await cap.stop();
    }
  });

  it("starting a stopped environment re-checks capacity", async () => {
    const cap = await startTestRuntime({ host: fixedHost(4, 8192) });
    try {
      const a = await cap.createEnv({ cpuCores: 3, memoryMb: 2048 });
      await cap.api("POST", `/environments/${a.id}/start`);
      await cap.api("POST", `/environments/${a.id}/stop`, { timeoutS: 3 });
      const b = await cap.createEnv({ cpuCores: 3, memoryMb: 2048 }); // takes the freed capacity
      expect(b.res.status).toBe(201);
      const restart = await cap.api("POST", `/environments/${a.id}/start`);
      expect(restart.status).toBe(409);
      expect(restart.body).toMatchObject({ error: { code: "CAPACITY_INSUFFICIENT" } });
      // restart of an exited environment is the same path and must not bypass the check
      const viaRestart = await cap.api("POST", `/environments/${a.id}/restart`);
      expect(viaRestart.status).toBe(409);
      expect((await cap.api("GET", `/environments/${a.id}/status`)).body).toMatchObject({ state: "exited" });
    } finally {
      await cap.stop();
    }
  });

  it("concurrent creates cannot both claim the last capacity", async () => {
    const cap = await startTestRuntime({ host: fixedHost(4, 8192) });
    try {
      const results = await Promise.all([1, 2, 3].map(() => cap.createEnv({ cpuCores: 2, memoryMb: 3072 })));
      const statuses = results.map((r) => r.res.status).sort();
      expect(statuses).toEqual([201, 201, 409]); // 4 cores / 8 GiB fit exactly two of these
    } finally {
      await cap.stop();
    }
  });
});

describe("events and failure detection", () => {
  it("emits started and stopped for requested transitions, and died (not stopped) for an external kill", async () => {
    const { id } = await t.createEnv();
    await t.api("POST", `/environments/${id}/start`);
    await expect.poll(() => t.events.some((e) => e.environmentId === id && e.kind === "started"), { timeout: 10_000 }).toBe(true);
    await t.api("POST", `/environments/${id}/stop`, { timeoutS: 3 });
    await expect.poll(() => t.events.some((e) => e.environmentId === id && e.kind === "stopped"), { timeout: 10_000 }).toBe(true);
    expect(t.events.some((e) => e.environmentId === id && e.kind === "died")).toBe(false);

    await t.api("POST", `/environments/${id}/start`);
    await sh("docker", ["kill", containerName(id)]);
    await expect.poll(() => t.events.some((e) => e.environmentId === id && e.kind === "died"), { timeout: 10_000 }).toBe(true);
    expect((await t.api("GET", `/environments/${id}/status`)).body).toMatchObject({ state: "exited", exitCode: 137 });
  });

  it("streams events over SSE", async () => {
    const { request } = await import("node:http");
    const seen: string[] = [];
    const req = request({ socketPath: t.runtime.socketPath, path: "/v1/events", headers: { authorization: `Bearer ${t.runtime.token}` } }, (res) => {
      expect(res.headers["content-type"]).toBe("text/event-stream");
      res.on("data", (c: Buffer) => seen.push(c.toString("utf8")));
    });
    req.end();
    const { id } = await t.createEnv();
    await t.api("POST", `/environments/${id}/start`);
    await expect.poll(() => seen.join(""), { timeout: 10_000 }).toContain(`"environmentId":"${id}","kind":"started"`);
    req.destroy();
  });

  it("a start whose env-agent never becomes healthy answers 504, emits health_failed and stops the container", async () => {
    const bad = await startTestRuntime({ healthTimeoutMs: 2500, probe: () => Promise.resolve(false) });
    try {
      const { id } = await bad.createEnv();
      const r = await bad.api("POST", `/environments/${id}/start`);
      expect(r.status).toBe(504);
      expect(r.body).toMatchObject({ error: { code: "HEALTH_TIMEOUT" } });
      expect(bad.events.some((e) => e.environmentId === id && e.kind === "health_failed")).toBe(true);
      expect((await bad.api("GET", `/environments/${id}/status`)).body).toMatchObject({ state: "exited" });
    } finally {
      await bad.stop();
    }
  });

  it("the env-agent token is read from the container to probe /health (the fake agent rejects anything else)", async () => {
    const { id } = await t.createEnv({ secrets: secrets() });
    expect((await t.api("POST", `/environments/${id}/start`)).status).toBe(200);
  });
});

describe("health probe against an untrusted container", () => {
  it("fails (and does not hang) when the env-agent answers with an oversized or never-ending body", async () => {
    const { createServer } = await import("node:http");
    const { httpHealthProbe } = await import("../../src/lifecycle/service.js");
    const big = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write("x".repeat(100_000));
    });
    const slow = createServer((_req, res) => {
      res.writeHead(200);
      const t = setInterval(() => res.write(" "), 100); // slow drip keeps the socket "active"
      res.on("close", () => { clearInterval(t); });
    });
    // The probe targets port 7801 on an IP, so bind loopback listeners to 7801 only if free; otherwise skip.
    const listen = (srv: ReturnType<typeof createServer>): Promise<boolean> => new Promise((r) => { srv.once("error", () => { r(false); }); srv.listen(7801, "127.0.0.1", () => { r(true); }); });
    const info = { ip: "127.0.0.1", env: { NEXUS_ENV_AGENT_TOKEN: "t" } } as unknown as Parameters<ReturnType<typeof httpHealthProbe>>[0];
    for (const srv of [big, slow]) {
      if (!(await listen(srv))) return; // port in use on this host: nothing to assert
      const started = Date.now();
      expect(await httpHealthProbe(1000)(info)).toBe(false);
      expect(Date.now() - started).toBeLessThan(2500);
      srv.closeAllConnections();
      await new Promise<void>((r) => srv.close(() => { r(); }));
    }
  });
});
