import type { ExecutionsQueryService } from "../../executions/executions-query.service.js";
import type { RealtimeService } from "../realtime.service.js";

/**
 * `executions` topic (T102): subscribers get a snapshot of recent summaries, then `execution.summary_changed`
 * deltas published by the event writer after each commit.
 */
export function registerExecutionsTopic(realtime: RealtimeService, queries: ExecutionsQueryService): void {
  realtime.registerSnapshotProvider("executions", async () => ({ items: await queries.recent(50) }));
}
