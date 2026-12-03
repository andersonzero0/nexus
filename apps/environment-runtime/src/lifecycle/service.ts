import { request as httpRequest } from "node:http";
import { ENV_RUNTIME_PORT_INTERNAL, EnvAgentHealthSchema, type EnvEndpoints, type RuntimeCapacity, type RuntimeEnvironmentCreate, type RuntimeStatus } from "@nexus/contracts";
import { capacityShortfall, computeCapacity, type HostResources, type Reservation } from "../capacity/capacity.js";
import type { ContainerInfo, ContainerStats, DockerGateway } from "../docker/gateway.js";
import { RuntimeError } from "../errors.js";
import type { ImageManager } from "../templates/images.js";
import type { TemplateRegistry } from "../templates/registry.js";

/** Asks a running container's env-agent whether the desktop is ready. */
export type HealthProbe = (info: ContainerInfo) => Promise<boolean>;

/** A healthy env-agent answers with a few hundred bytes; the container is untrusted, so anything bigger is a failed probe. */
const MAX_HEALTH_BYTES = 4096;

export function httpHealthProbe(timeoutMs = 2000): HealthProbe {
  return (info) =>
    new Promise<boolean>((resolve) => {
      if (!info.ip) {
        resolve(false);
        return;
      }
      const token = info.env["NEXUS_ENV_AGENT_TOKEN"] ?? "";
      let done = false;
      const finish = (ok: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        resolve(ok);
      };
      const req = httpRequest({ host: info.ip, port: ENV_RUNTIME_PORT_INTERNAL.envAgent, path: "/health", timeout: timeoutMs, headers: { authorization: `Bearer ${token}` } }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_HEALTH_BYTES) {
            req.destroy();
            finish(false);
          } else {
            chunks.push(c);
          }
        });
        res.on("end", () => {
          try {
            finish(res.statusCode === 200 && EnvAgentHealthSchema.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).ready);
          } catch {
            finish(false);
          }
        });
        res.on("error", () => { finish(false); });
      });
      // The socket timeout above only fires on idle; this one bounds the whole probe (a slow-drip response cannot stall start).
      const deadline = setTimeout(() => {
        req.destroy();
        finish(false);
      }, timeoutMs);
      req.on("timeout", () => { req.destroy(); });
      req.on("error", () => { finish(false); });
      req.end();
    });
}

export interface ServiceOptions {
  readonly healthTimeoutMs: number;
  readonly healthPollMs?: number;
  readonly hostReserveMemoryMb: number;
}

const OCCUPYING: ReadonlySet<RuntimeStatus["state"]> = new Set(["created", "running"]);

export class EnvironmentService {
  /** Environments whose next `die` is a stop the runtime asked for (so it is reported as `stopped`, not `died`). */
  readonly expectedStops = new Set<string>();
  private lock: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly docker: DockerGateway,
    private readonly registry: TemplateRegistry,
    private readonly images: ImageManager,
    private readonly host: HostResources,
    private readonly probe: HealthProbe,
    private readonly opts: ServiceOptions,
    private readonly onHealthFailed: (environmentId: string, reason: string) => void,
  ) {}

  /** Capacity checks and the container creation/start that follows must not interleave, or two requests could both pass. */
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn);
    this.lock = next.catch(() => undefined);
    return next;
  }

  private reservations(all: readonly ContainerInfo[], except?: string): Reservation[] {
    return all.filter((c) => OCCUPYING.has(c.state) && c.environmentId !== except).map((c) => ({ cpuCores: c.cpuCores, memoryMb: c.memoryMb }));
  }

  async capacity(): Promise<RuntimeCapacity> {
    return computeCapacity(this.host, this.reservations(await this.docker.list()), this.opts.hostReserveMemoryMb);
  }

  private async requireCapacity(request: Reservation, except?: string): Promise<void> {
    const cap = computeCapacity(this.host, this.reservations(await this.docker.list(), except), this.opts.hostReserveMemoryMb);
    const short = capacityShortfall(cap, request);
    if (short) throw new RuntimeError(409, "CAPACITY_INSUFFICIENT", "not enough CPU or memory for this environment", { ...short });
  }

  /** Bounds shared by `create` and `recreate`; the image must be built. */
  private async validated(input: RuntimeEnvironmentCreate): Promise<{ imageRef: string; resolution: NonNullable<RuntimeEnvironmentCreate["resolution"]> }> {
    const def = this.registry.get(input.templateKey);
    if (!def) throw new RuntimeError(424, "TEMPLATE_UNAVAILABLE", `unknown template ${input.templateKey}`);
    const p = def.manifest.params;
    if (input.cpuCores < p.cpuCores.min || input.cpuCores > p.cpuCores.max || input.memoryMb < p.memoryMb.min || input.memoryMb > p.memoryMb.max) {
      throw new RuntimeError(400, "INVALID_PARAMS", "cpuCores/memoryMb are outside the template's bounds");
    }
    if (input.resolution && !p.resolution.allowed.some((r) => r.width === input.resolution?.width && r.height === input.resolution.height)) {
      throw new RuntimeError(400, "INVALID_PARAMS", "resolution is not allowed by the template");
    }
    if ((await this.images.status(def.key)).status !== "ready") throw new RuntimeError(424, "TEMPLATE_UNAVAILABLE", `image for template ${def.key} is not ready`);
    return { imageRef: def.imageRef, resolution: input.resolution ?? p.resolution.default };
  }

  create(input: RuntimeEnvironmentCreate): Promise<{ containerId: string; networkId: string }> {
    return this.serialized(async () => {
      const v = await this.validated(input);
      if (await this.docker.inspect(input.id)) throw new RuntimeError(409, "ALREADY_EXISTS", `environment ${input.id} already exists`);
      await this.requireCapacity({ cpuCores: input.cpuCores, memoryMb: input.memoryMb });
      return this.docker.create({ id: input.id, imageRef: v.imageRef, cpuCores: input.cpuCores, memoryMb: input.memoryMb, resolution: v.resolution, secrets: input.secrets });
    });
  }

  /**
   * Applies changed CPU/memory/resolution (US5 "applied on next start"): a container's limits and display size are fixed
   * at creation, so the stopped container is replaced by one with the new values. Network and home volume are kept, so
   * nothing the user or an agent stored in `/config` is lost. A running environment is never touched.
   */
  recreate(input: RuntimeEnvironmentCreate): Promise<{ containerId: string; networkId: string }> {
    return this.serialized(async () => {
      // A missing container is allowed: that is how an environment whose container was removed outside NEXUS gets a new one
      // (the network and home volume are kept, and the docker gateway tolerates the absence).
      const info = await this.docker.inspect(input.id);
      if (!info && !(await this.docker.hasHome(input.id))) throw new RuntimeError(404, "NOT_FOUND", `environment ${input.id} does not exist`);
      if (info?.state === "running") throw new RuntimeError(409, "NOT_STOPPED", "stop the environment before changing its parameters");
      const v = await this.validated(input);
      await this.requireCapacity({ cpuCores: input.cpuCores, memoryMb: input.memoryMb }, input.id);
      return this.docker.recreate({ id: input.id, imageRef: v.imageRef, cpuCores: input.cpuCores, memoryMb: input.memoryMb, resolution: v.resolution, secrets: input.secrets });
    });
  }

  private async require(id: string): Promise<ContainerInfo> {
    const info = await this.docker.inspect(id);
    if (!info) throw new RuntimeError(404, "NOT_FOUND", `environment ${id} does not exist`);
    return info;
  }

  private async waitHealthy(id: string): Promise<EnvEndpoints> {
    const deadline = Date.now() + this.opts.healthTimeoutMs;
    const poll = this.opts.healthPollMs ?? 1000;
    for (;;) {
      const info = await this.require(id);
      if (info.state !== "running") {
        throw new RuntimeError(502, "CONTAINER_EXITED", `environment exited while starting (exit code ${String(info.exitCode ?? "unknown")})`);
      }
      const remaining = Math.max(1, deadline - Date.now());
      const healthy = await Promise.race([this.probe(info), new Promise<boolean>((r) => setTimeout(() => { r(false); }, remaining).unref())]);
      if (healthy) {
        return { envAgentUrl: `http://${info.ip ?? ""}:${String(ENV_RUNTIME_PORT_INTERNAL.envAgent)}`, streamUrl: `http://${info.ip ?? ""}:${String(ENV_RUNTIME_PORT_INTERNAL.stream)}` };
      }
      if (Date.now() >= deadline) throw new RuntimeError(504, "HEALTH_TIMEOUT", `env-agent was not ready within ${String(this.opts.healthTimeoutMs)} ms`);
      await new Promise((r) => setTimeout(r, poll));
    }
  }

  /** Starts (or re-checks capacity for) the environment and waits for its env-agent; a start that never becomes healthy is stopped. */
  async start(id: string): Promise<EnvEndpoints> {
    await this.serialized(async () => {
      const info = await this.require(id);
      if (info.state === "running") return;
      await this.requireCapacity({ cpuCores: info.cpuCores, memoryMb: info.memoryMb }, id);
      await this.docker.start(id);
    });
    return this.waitOrStop(id);
  }

  /** Same capacity rules as `start`: restarting an exited environment re-reserves its CPU/memory first. */
  async restart(id: string): Promise<EnvEndpoints> {
    await this.serialized(async () => {
      const info = await this.require(id);
      if (info.state !== "running") await this.requireCapacity({ cpuCores: info.cpuCores, memoryMb: info.memoryMb }, id);
      this.expectStop(id);
      await this.docker.restart(id, 20);
    });
    return this.waitOrStop(id);
  }

  private async waitOrStop(id: string): Promise<EnvEndpoints> {
    try {
      return await this.waitHealthy(id);
    } catch (e) {
      if (e instanceof RuntimeError && e.code === "HEALTH_TIMEOUT") {
        this.onHealthFailed(id, e.message);
        this.expectStop(id);
        await this.docker.stop(id, 5).catch(() => undefined);
      }
      throw e;
    }
  }

  async stop(id: string, timeoutS: number): Promise<void> {
    await this.require(id);
    this.expectStop(id);
    await this.docker.stop(id, timeoutS);
  }

  async remove(id: string): Promise<void> {
    this.expectStop(id);
    await this.docker.remove(id);
  }

  private expectStop(id: string): void {
    this.expectedStops.add(id);
    setTimeout(() => this.expectedStops.delete(id), 30_000).unref();
  }

  async status(id: string): Promise<RuntimeStatus> {
    const info = await this.docker.inspect(id);
    if (!info) return { state: "missing" };
    return { state: info.state, ...(info.exitCode !== undefined ? { exitCode: info.exitCode } : {}), ...(info.oomKilled ? { oomKilled: true } : {}) };
  }

  async stats(id: string): Promise<ContainerStats> {
    const info = await this.require(id);
    if (info.state !== "running") throw new RuntimeError(409, "NOT_RUNNING", "environment is not running");
    return this.docker.stats(id);
  }

  async logs(id: string, tail: number): Promise<string[]> {
    await this.require(id);
    return this.docker.logs(id, tail);
  }
}
