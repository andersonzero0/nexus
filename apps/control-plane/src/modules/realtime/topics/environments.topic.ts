import type { EnvironmentSummary, EnvironmentTemplate } from "@nexus/contracts";
import type { RealtimeService } from "../realtime.service.js";

export interface EnvironmentsTopicSource {
  list(): Promise<EnvironmentSummary[]>;
  listTemplates(): Promise<EnvironmentTemplate[]>;
}

/** `environments` topic (T155): a snapshot of environments and templates, then `environment.*` / `template.image_progress` deltas. */
export function registerEnvironmentsTopic(realtime: RealtimeService, source: EnvironmentsTopicSource): void {
  realtime.registerSnapshotProvider("environments", async () => ({ items: await source.list(), templates: await source.listTemplates() }));
}
