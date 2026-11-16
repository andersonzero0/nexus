import { describe, expect, it } from "vitest";
import { capacityShortfall, computeCapacity, type HostResources } from "../../src/capacity/capacity.js";
import { translateDockerEvent } from "../../src/events/events.js";
import { buildContainerSpec, containerName } from "../../src/docker/spec.js";

const host = (cpu: number, total: number, avail: number): HostResources => ({ cpuCoresTotal: () => cpu, memoryMbTotal: () => total, memoryMbAvailable: () => avail });

describe("capacity math", () => {
  it("memory available is the stricter of (total − reserved − reserve) and the kernel's MemAvailable", () => {
    expect(computeCapacity(host(8, 16384, 16384), [{ cpuCores: 2, memoryMb: 4096 }], 1024)).toMatchObject({ cpuCoresReserved: 2, memoryMbReserved: 4096, memoryMbAvailable: 11264 });
    expect(computeCapacity(host(8, 16384, 3000), [], 1024).memoryMbAvailable).toBe(3000);
    expect(computeCapacity(host(8, 4096, 4096), [{ cpuCores: 1, memoryMb: 4096 }], 1024).memoryMbAvailable).toBe(0);
  });
  it("reports the shortfall only when the request does not fit", () => {
    const cap = computeCapacity(host(4, 8192, 8192), [{ cpuCores: 2, memoryMb: 4096 }], 0);
    expect(capacityShortfall(cap, { cpuCores: 2, memoryMb: 4096 })).toBeUndefined();
    expect(capacityShortfall(cap, { cpuCores: 2.5, memoryMb: 1024 })).toEqual({ requested: { cpuCores: 2.5, memoryMb: 1024 }, available: { cpuCores: 2, memoryMb: 4096 } });
    expect(capacityShortfall(cap, { cpuCores: 1, memoryMb: 4097 })?.available.memoryMb).toBe(4096);
  });
});

describe("docker event translation", () => {
  const id = "e1";
  it("a die the runtime asked for is `stopped`, any other die is `died` with its exit code", () => {
    expect(translateDockerEvent({ environmentId: id, action: "die", exitCode: 0 }, new Set([id]))).toMatchObject({ kind: "stopped" });
    expect(translateDockerEvent({ environmentId: id, action: "die", exitCode: 137 }, new Set())).toEqual({ environmentId: id, kind: "died", detail: { exitCode: 137 } });
  });
  it("maps start, oom and unhealthy, and ignores everything else", () => {
    expect(translateDockerEvent({ environmentId: id, action: "start", exitCode: undefined }, new Set())?.kind).toBe("started");
    expect(translateDockerEvent({ environmentId: id, action: "oom", exitCode: undefined }, new Set())?.kind).toBe("oom");
    expect(translateDockerEvent({ environmentId: id, action: "health_status: unhealthy", exitCode: undefined }, new Set())?.kind).toBe("health_failed");
    expect(translateDockerEvent({ environmentId: id, action: "exec_create", exitCode: undefined }, new Set())).toBeUndefined();
  });
});

describe("container spec", () => {
  const input = { id: "11111111-1111-4111-8111-111111111111", imageRef: "img:1", cpuCores: 1.5, memoryMb: 2048, resolution: undefined, secrets: { envAgentToken: "a".repeat(20), streamPassword: "b".repeat(16), streamMasterToken: "c".repeat(20) } };
  it("never publishes ports or binds host paths, whatever the input", () => {
    const spec = buildContainerSpec(input);
    expect(spec.name).toBe(containerName(input.id));
    expect(spec.ExposedPorts).toBeUndefined();
    expect(spec.HostConfig?.PortBindings).toBeUndefined();
    expect(spec.HostConfig?.Binds).toBeUndefined();
    expect(spec.HostConfig?.Mounts).toHaveLength(1);
    expect(spec.HostConfig?.NanoCpus).toBe(1.5e9);
    expect(spec.HostConfig?.Memory).toBe(spec.HostConfig?.MemorySwap);
  });
  it("sets the manual resolution only when one is given", () => {
    expect(buildContainerSpec(input).Env?.some((e) => e.startsWith("SELKIES_MANUAL_WIDTH"))).toBe(false);
    expect(buildContainerSpec({ ...input, resolution: { width: 1280, height: 720 } }).Env).toContain("SELKIES_MANUAL_WIDTH=1280");
  });
});
