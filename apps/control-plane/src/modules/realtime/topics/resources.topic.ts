import type { ResourceSummary } from "@nexus/contracts";
import type { RealtimeService } from "../realtime.service.js";

export interface ResourcesTopicSource {
  list(): Promise<ResourceSummary[]>;
}

/** `resources` topic (T155): a snapshot of the registry, then `resource.changed` deltas on status and control changes. */
export function registerResourcesTopic(realtime: RealtimeService, source: ResourcesTopicSource): void {
  realtime.registerSnapshotProvider("resources", async () => ({ items: await source.list() }));
}
