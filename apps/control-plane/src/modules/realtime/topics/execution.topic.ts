import type { RealtimeService } from "../realtime.service.js";

export type WireExecutionEvent = Record<string, unknown> & { seq: number; type: string };

/**
 * `execution:<id>` topic (T102): live delivery only. History comes from Postgres backfill (`BackfillService`), so the
 * socket is never the only source (Principle VI). The event writer calls this after the transaction commits.
 */
export function publishExecutionEvent(realtime: RealtimeService, ev: WireExecutionEvent): void {
  realtime.publish(`execution:${String(ev["executionId"])}`, ev, ev.seq);
}
