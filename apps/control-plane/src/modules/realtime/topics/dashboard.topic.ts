import type { DashboardMetrics } from "@nexus/contracts";
import type { RealtimeService } from "../realtime.service.js";

/** `dashboard` topic (T229): a snapshot of the headline metrics on subscribe, then `dashboard.metrics` pushes. */
export function registerDashboardTopic(realtime: RealtimeService, source: { metrics(): Promise<DashboardMetrics> }): void {
  realtime.registerSnapshotProvider("dashboard", async () => ({ metrics: await source.metrics() }));
}
