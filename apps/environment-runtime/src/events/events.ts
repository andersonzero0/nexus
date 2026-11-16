import type { EnvRuntimeEvent } from "@nexus/contracts";
import type { DockerEvent } from "../docker/gateway.js";

type Listener = (e: EnvRuntimeEvent) => void;

/** Fan-out of runtime events to SSE subscribers. */
export class EventHub {
  private readonly listeners = new Set<Listener>();
  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  emit(e: EnvRuntimeEvent): void {
    for (const l of this.listeners) l(e);
  }
  get size(): number {
    return this.listeners.size;
  }
}

/**
 * Maps a Docker container event to a runtime event. A `die` that follows a stop the runtime asked for is `stopped`,
 * anything else is `died` (a crash or an external kill the control plane must learn about).
 */
export function translateDockerEvent(e: DockerEvent, expectedStops: ReadonlySet<string>): EnvRuntimeEvent | undefined {
  switch (e.action) {
    case "start":
      return { environmentId: e.environmentId, kind: "started" };
    case "oom":
      return { environmentId: e.environmentId, kind: "oom" };
    case "die":
      return expectedStops.has(e.environmentId)
        ? { environmentId: e.environmentId, kind: "stopped", detail: { exitCode: e.exitCode } }
        : { environmentId: e.environmentId, kind: "died", detail: { exitCode: e.exitCode } };
    case "health_status: unhealthy":
      return { environmentId: e.environmentId, kind: "health_failed" };
    default:
      return undefined;
  }
}
