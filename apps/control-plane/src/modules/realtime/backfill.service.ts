import { Inject, Injectable } from "@nestjs/common";
import { EXECUTION_EVENT_SOURCE, type ExecutionEventSource, type WireEvent } from "./event-source.js";

const PAGE = 500;

export interface BackfillResult {
  readonly events: WireEvent[];
  /** Highest seq sent (or `afterSeq` when nothing newer existed). */
  readonly lastSeq: number;
}

/**
 * Execution-topic backfill (T055, ADR-0005): replay persisted events with `seq > afterSeq` in order. The
 * caller registers for live events *before* calling this and de-duplicates by seq, so no event is lost
 * between the read and the switch to live delivery.
 */
@Injectable()
export class BackfillService {
  private source: ExecutionEventSource;

  constructor(@Inject(EXECUTION_EVENT_SOURCE) source: ExecutionEventSource) {
    this.source = source;
  }

  /** Test seam / alternative storage. */
  setSource(source: ExecutionEventSource): void {
    this.source = source;
  }

  async backfill(executionId: string, afterSeq: number): Promise<BackfillResult> {
    const events: WireEvent[] = [];
    let cursor = afterSeq;
    for (;;) {
      const page = await this.source.readAfter(executionId, cursor, PAGE);
      for (const e of page) {
        if (e.seq <= cursor) continue; // defensive: never go backwards or duplicate
        events.push(e);
        cursor = e.seq;
      }
      if (page.length < PAGE) break;
    }
    return { events, lastSeq: cursor };
  }
}
