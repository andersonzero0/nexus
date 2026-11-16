import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { startApiServer } from "./api/server.js";
import { nodeHostResources, type HostResources } from "./capacity/capacity.js";
import type { RuntimeConfig } from "./config.js";
import { DockerodeGateway, type DockerGateway } from "./docker/gateway.js";
import { EventHub, translateDockerEvent } from "./events/events.js";
import { EnvironmentService, httpHealthProbe, type HealthProbe } from "./lifecycle/service.js";
import { ImageManager, scriptImageBuilder, type ImageBuilder } from "./templates/images.js";
import { defaultTemplates, type TemplateRegistry } from "./templates/registry.js";

/** The bearer token only the control plane may use. Lives in a 0600 file under `$NEXUS_DATA` (never an env var or a log line). */
export function loadOrCreateRuntimeToken(path: string): string {
  if (existsSync(path)) {
    const t = readFileSync(path, "utf8").trim();
    if (t.length >= 32) return t;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString("base64url");
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
  renameSync(tmp, path);
  chmodSync(path, 0o600);
  return token;
}

export interface RuntimeOverrides {
  readonly docker?: DockerGateway;
  readonly templates?: TemplateRegistry;
  readonly host?: HostResources;
  readonly probe?: HealthProbe;
  readonly imageBuilder?: ImageBuilder;
}

export interface RunningRuntime {
  readonly socketPath: string;
  readonly token: string;
  readonly hub: EventHub;
  close(): Promise<void>;
}

export async function startEnvironmentRuntime(config: RuntimeConfig, overrides: RuntimeOverrides = {}, log: (line: string) => void = () => undefined): Promise<RunningRuntime> {
  const token = loadOrCreateRuntimeToken(config.tokenPath);
  const docker = overrides.docker ?? new DockerodeGateway();
  const registry = overrides.templates ?? defaultTemplates();
  const hub = new EventHub();
  const images = new ImageManager(registry, docker, overrides.imageBuilder ?? scriptImageBuilder(config.repoRoot), hub);
  const service = new EnvironmentService(
    docker,
    registry,
    images,
    overrides.host ?? nodeHostResources,
    overrides.probe ?? httpHealthProbe(),
    { healthTimeoutMs: config.healthTimeoutMs, hostReserveMemoryMb: config.hostReserveMemoryMb },
    (environmentId, reason) => { hub.emit({ environmentId, kind: "health_failed", detail: { reason } }); },
  );
  const api = await startApiServer({ socketPath: config.socketPath, token, service, images, hub });

  let stopWatching: (() => void) | undefined;
  let closed = false;
  const watch = async (): Promise<void> => {
    try {
      stopWatching = await docker.watch(
        (e) => {
          const ev = translateDockerEvent(e, service.expectedStops);
          if (e.action === "die") service.expectedStops.delete(e.environmentId);
          if (ev) hub.emit(ev);
        },
        (err) => {
          log(`docker event stream error: ${err.message}`);
          if (!closed) setTimeout(() => { void watch(); }, 2000).unref();
        },
      );
    } catch (e) {
      log(`cannot watch docker events: ${e instanceof Error ? e.message : "unknown error"}`);
      if (!closed) setTimeout(() => { void watch(); }, 5000).unref();
    }
  };
  await watch();

  return {
    socketPath: config.socketPath,
    token,
    hub,
    close: async () => {
      closed = true;
      stopWatching?.();
      await api.close();
    },
  };
}
