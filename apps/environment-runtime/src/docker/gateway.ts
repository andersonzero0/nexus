import Docker from "dockerode";
import type { ContainerCreateOptions } from "dockerode";
import type { RuntimeStatus } from "@nexus/contracts";
import { RuntimeError } from "../errors.js";
import { buildContainerSpec, buildNetworkSpec, containerName, networkName, volumeName, type ContainerInput } from "./spec.js";

export interface ContainerInfo {
  readonly environmentId: string;
  readonly containerId: string;
  readonly networkId: string | undefined;
  readonly state: RuntimeStatus["state"];
  readonly exitCode: number | undefined;
  readonly oomKilled: boolean | undefined;
  /** IPv4 address on the environment's own bridge (undefined while not running). */
  readonly ip: string | undefined;
  readonly cpuCores: number;
  readonly memoryMb: number;
  /** Plain env vars of the container; the runtime reads only its own `NEXUS_ENV_AGENT_TOKEN` to probe `/health`. */
  readonly env: Readonly<Record<string, string>>;
}

export interface DockerEvent {
  readonly environmentId: string;
  readonly action: string;
  readonly exitCode: number | undefined;
}

export interface ContainerStats {
  readonly cpuPercent: number;
  readonly memoryBytes: number;
  readonly memoryLimitBytes: number;
  readonly at: string;
}

/** The Docker operations the runtime needs. Nothing here accepts a free-form container spec. */
export interface DockerGateway {
  imageId(ref: string): Promise<string | undefined>;
  create(input: ContainerInput): Promise<{ containerId: string; networkId: string }>;
  start(environmentId: string): Promise<void>;
  stop(environmentId: string, timeoutS: number): Promise<void>;
  restart(environmentId: string, timeoutS: number): Promise<void>;
  remove(environmentId: string): Promise<void>;
  /** Replaces the (stopped) container with one built from `input`, keeping the environment's network and volume. */
  recreate(input: ContainerInput): Promise<{ containerId: string; networkId: string }>;
  inspect(environmentId: string): Promise<ContainerInfo | undefined>;
  /** Whether the environment's home volume still exists (it outlives its container, so it tells a known environment from an unknown id). */
  hasHome(environmentId: string): Promise<boolean>;
  list(): Promise<ContainerInfo[]>;
  stats(environmentId: string): Promise<ContainerStats>;
  logs(environmentId: string, tail: number): Promise<string[]>;
  /** Subscribes to lifecycle events of NEXUS environment containers; returns the unsubscribe function. */
  watch(onEvent: (e: DockerEvent) => void, onError: (e: Error) => void): Promise<() => void>;
}

interface LooseStats {
  cpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number; online_cpus?: number };
  precpu_stats?: { cpu_usage?: { total_usage?: number }; system_cpu_usage?: number };
  memory_stats?: { usage?: number; limit?: number; stats?: Record<string, number> };
}

function statusCode(e: unknown): number | undefined {
  return typeof e === "object" && e !== null && "statusCode" in e ? Number((e).statusCode) : undefined;
}

function toInfo(id: string, c: Docker.ContainerInspectInfo): ContainerInfo {
  const nets = c.NetworkSettings.Networks as Record<string, { IPAddress?: string; NetworkID?: string } | undefined>;
  const net = nets[networkName(id)];
  const env: Record<string, string> = {};
  for (const line of c.Config.Env) {
    const i = line.indexOf("=");
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1);
  }
  const s = c.State;
  const state: RuntimeStatus["state"] = s.Dead ? "dead" : s.Running ? "running" : s.Status === "created" ? "created" : "exited";
  return {
    environmentId: id,
    containerId: c.Id,
    networkId: net?.NetworkID,
    state,
    exitCode: state === "exited" || state === "dead" ? s.ExitCode : undefined,
    oomKilled: s.OOMKilled,
    ip: s.Running && net?.IPAddress ? net.IPAddress : undefined,
    cpuCores: (c.HostConfig.NanoCpus ?? 0) / 1e9,
    memoryMb: Math.round((c.HostConfig.Memory ?? 0) / 1024 / 1024),
    env,
  };
}

export class DockerodeGateway implements DockerGateway {
  constructor(private readonly docker: Docker = new Docker()) {}

  async imageId(ref: string): Promise<string | undefined> {
    try {
      return (await this.docker.getImage(ref).inspect()).Id;
    } catch (e) {
      if (statusCode(e) === 404) return undefined;
      throw e;
    }
  }

  async create(input: ContainerInput): Promise<{ containerId: string; networkId: string }> {
    const id = input.id;
    let network: Docker.Network | undefined;
    let volumeCreated = false;
    try {
      network = await this.docker.createNetwork(buildNetworkSpec(id));
      await this.docker.createVolume({ Name: volumeName(id), Labels: { "nexus.environment": id, "nexus.managed": "true" } });
      volumeCreated = true;
      const container = await this.docker.createContainer(buildContainerSpec(input) satisfies ContainerCreateOptions);
      return { containerId: container.id, networkId: network.id };
    } catch (e) {
      // Leave nothing behind when a later step fails (a half-created environment would leak its network/volume).
      if (volumeCreated) await this.docker.getVolume(volumeName(id)).remove().catch(() => undefined);
      if (network) await network.remove().catch(() => undefined);
      if (statusCode(e) === 404) throw new RuntimeError(424, "TEMPLATE_UNAVAILABLE", `image ${input.imageRef} is not available`);
      if (statusCode(e) === 409) throw new RuntimeError(409, "ALREADY_EXISTS", `environment ${id} already exists`);
      throw e;
    }
  }

  async start(id: string): Promise<void> {
    await this.docker.getContainer(containerName(id)).start().catch((e: unknown) => {
      if (statusCode(e) === 304) return; // already running
      throw this.translate(e, id);
    });
  }

  async stop(id: string, timeoutS: number): Promise<void> {
    await this.docker.getContainer(containerName(id)).stop({ t: timeoutS }).catch((e: unknown) => {
      if (statusCode(e) === 304) return; // already stopped
      throw this.translate(e, id);
    });
  }

  async restart(id: string, timeoutS: number): Promise<void> {
    await this.docker.getContainer(containerName(id)).restart({ t: timeoutS }).catch((e: unknown) => {
      throw this.translate(e, id);
    });
  }

  async remove(id: string): Promise<void> {
    const ignoreMissing = (e: unknown): void => {
      if (statusCode(e) !== 404) throw e;
    };
    await this.docker.getContainer(containerName(id)).remove({ force: true, v: true }).catch(ignoreMissing);
    await this.docker.getNetwork(networkName(id)).remove().catch(ignoreMissing);
    await this.docker.getVolume(volumeName(id)).remove({ force: true }).catch(ignoreMissing);
  }

  async recreate(input: ContainerInput): Promise<{ containerId: string; networkId: string }> {
    const id = input.id;
    const ignoreMissing = (e: unknown): void => {
      if (statusCode(e) !== 404) throw e;
    };
    await this.docker.getContainer(containerName(id)).remove({ force: true }).catch(ignoreMissing);
    // The network and the home volume are what must survive; recreate them only if something removed them meanwhile.
    let network = this.docker.getNetwork(networkName(id));
    let networkId: string;
    try {
      networkId = ((await network.inspect()) as { Id: string }).Id;
    } catch (e) {
      ignoreMissing(e);
      network = await this.docker.createNetwork(buildNetworkSpec(id));
      networkId = network.id;
    }
    await this.docker.createVolume({ Name: volumeName(id), Labels: { "nexus.environment": id, "nexus.managed": "true" } });
    try {
      const container = await this.docker.createContainer(buildContainerSpec(input) satisfies ContainerCreateOptions);
      return { containerId: container.id, networkId };
    } catch (e) {
      if (statusCode(e) === 404) throw new RuntimeError(424, "TEMPLATE_UNAVAILABLE", `image ${input.imageRef} is not available`);
      throw e;
    }
  }

  async hasHome(id: string): Promise<boolean> {
    try {
      await this.docker.getVolume(volumeName(id)).inspect();
      return true;
    } catch (e) {
      if (statusCode(e) === 404) return false;
      throw e;
    }
  }

  async inspect(id: string): Promise<ContainerInfo | undefined> {
    try {
      return toInfo(id, await this.docker.getContainer(containerName(id)).inspect());
    } catch (e) {
      if (statusCode(e) === 404) return undefined;
      throw e;
    }
  }

  async list(): Promise<ContainerInfo[]> {
    const rows = await this.docker.listContainers({ all: true, filters: { label: ["nexus.managed=true"] } });
    const out: ContainerInfo[] = [];
    for (const r of rows) {
      const id = r.Labels["nexus.environment"];
      if (!id) continue;
      const info = await this.inspect(id);
      if (info) out.push(info);
    }
    return out;
  }

  async stats(id: string): Promise<ContainerStats> {
    let raw: LooseStats;
    try {
      raw = await this.docker.getContainer(containerName(id)).stats({ stream: false });
    } catch (e) {
      throw this.translate(e, id);
    }
    // The daemon omits several of these fields on a first sample or on cgroup v2; treat missing as zero.
    const cpuDelta = (raw.cpu_stats?.cpu_usage?.total_usage ?? 0) - (raw.precpu_stats?.cpu_usage?.total_usage ?? 0);
    const sysDelta = (raw.cpu_stats?.system_cpu_usage ?? 0) - (raw.precpu_stats?.system_cpu_usage ?? 0);
    const cpus = raw.cpu_stats?.online_cpus ?? 1;
    const cache = raw.memory_stats?.stats?.["inactive_file"] ?? 0;
    return {
      cpuPercent: sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0,
      memoryBytes: Math.max(0, (raw.memory_stats?.usage ?? 0) - cache),
      memoryLimitBytes: raw.memory_stats?.limit ?? 0,
      at: new Date().toISOString(),
    };
  }

  async logs(id: string, tail: number): Promise<string[]> {
    let buf: Buffer;
    try {
      buf = await this.docker.getContainer(containerName(id)).logs({ stdout: true, stderr: true, tail, timestamps: false });
    } catch (e) {
      throw this.translate(e, id);
    }
    // Non-TTY logs are multiplexed: 8-byte header (stream, 0,0,0, big-endian length) per frame.
    const lines: string[] = [];
    let off = 0;
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off + 4);
      lines.push(...buf.subarray(off + 8, off + 8 + len).toString("utf8").split("\n").filter((l) => l.length > 0));
      off += 8 + len;
    }
    return lines.slice(-tail);
  }

  async watch(onEvent: (e: DockerEvent) => void, onError: (e: Error) => void): Promise<() => void> {
    const stream = await this.docker.getEvents({ filters: { type: ["container"], label: ["nexus.managed=true"] } });
    let buffered = "";
    stream.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf8");
      let nl: number;
      while ((nl = buffered.indexOf("\n")) >= 0) {
        const line = buffered.slice(0, nl);
        buffered = buffered.slice(nl + 1);
        if (!line.trim()) continue;
        try {
          const ev = JSON.parse(line) as { Action?: string; Actor?: { Attributes?: Record<string, string> } };
          const id = ev.Actor?.Attributes?.["nexus.environment"];
          const code = ev.Actor?.Attributes?.["exitCode"];
          if (id && ev.Action) onEvent({ environmentId: id, action: ev.Action, exitCode: code === undefined ? undefined : Number(code) });
        } catch {
          // ignore a malformed line
        }
      }
    });
    stream.on("error", (e: Error) => { onError(e); });
    return () => {
      (stream as unknown as { destroy(): void }).destroy();
    };
  }

  private translate(e: unknown, id: string): unknown {
    if (statusCode(e) === 404) return new RuntimeError(404, "NOT_FOUND", `environment ${id} does not exist`);
    return e;
  }
}
