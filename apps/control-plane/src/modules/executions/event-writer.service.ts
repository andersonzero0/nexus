import { Inject, Injectable } from "@nestjs/common";
import { ExecutionEventSchema, type ExecutionEventType } from "@nexus/contracts";
import { uuidv7 } from "@nexus/domain";
import { currentTraceId } from "@nexus/telemetry";
import { eq, sql } from "drizzle-orm";
import { DATABASE, type Database, type Tx } from "../../infra/db/client.js";
import { executionEvents, executions } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { publishExecutionEvent, type WireExecutionEvent } from "../realtime/topics/execution.topic.js";

export type { WireExecutionEvent };
import { toSummary } from "./execution-mapper.js";

export interface NewEvent {
  readonly type: ExecutionEventType;
  readonly actor: "user" | "platform" | "runtime" | "agent";
  readonly payload: Record<string, unknown>;
  readonly stepId?: string;
  readonly toolInvocationId?: string;
  readonly resourceId?: string;
  readonly visualCaptureId?: string;
  readonly approvalRequestId?: string;
  readonly traceId?: string;
}

/** A unit of work inside one DB transaction; events and summary deltas are published only after it commits. */
export interface TxContext {
  readonly tx: Tx;
  /** Allocates the next gap-free `seq`, validates, redacts and inserts the event. */
  emit(executionId: string, event: NewEvent): Promise<WireExecutionEvent>;
  /** Marks an execution whose summary changed (publishes an `executions` delta after commit). */
  touch(executionId: string): void;
  /** Runs `fn` after the transaction commits (never on rollback); a throwing callback is ignored. */
  afterCommit(fn: () => void): void;
}

/**
 * The only writer of `execution_events` (T093). `seq` is allocated by incrementing `executions.last_seq`; that UPDATE
 * holds the row lock until commit, so concurrent writers serialize and `seq` is gap-free per execution. The event and
 * the state change it describes commit atomically; the live publish happens after commit (Principle VI/VII).
 */
@Injectable()
export class EventWriterService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  async run<T>(fn: (ctx: TxContext) => Promise<T>): Promise<T> {
    const pending: WireExecutionEvent[] = [];
    const touched = new Set<string>();
    const afterCommit: Array<() => void> = [];
    const result = await this.db.transaction(async (tx) => {
      const ctx: TxContext = {
        tx,
        touch: (id) => {
          touched.add(id);
        },
        afterCommit: (fn) => {
          afterCommit.push(fn);
        },
        emit: async (executionId, ev) => {
          const wire = await this.insert(tx, executionId, ev);
          pending.push(wire);
          touched.add(executionId);
          return wire;
        },
      };
      return fn(ctx);
    });
    // committed: now publish
    for (const ev of pending) publishExecutionEvent(this.realtime, ev);
    await this.publishSummaries(touched);
    for (const fn of afterCommit) {
      try {
        fn();
      } catch {
        // a failing hook must not turn a committed change into an error
      }
    }
    return result;
  }

  private async insert(tx: Tx, executionId: string, ev: NewEvent): Promise<WireExecutionEvent> {
    const bumped = await tx.update(executions).set({ lastSeq: sql`${executions.lastSeq} + 1` }).where(eq(executions.id, executionId)).returning({ seq: executions.lastSeq });
    const seq = bumped[0]?.seq;
    if (seq === undefined) throw new Error(`Cannot append event: execution ${executionId} not found`);
    const id = uuidv7();
    const at = new Date();
    const payload = this.redaction.redactJson(ev.payload);
    // an event written inside a span (a tool call) carries that span's trace id, so the exported trace joins the event history
    const traceId = ev.traceId ?? currentTraceId();
    const wire = {
      id,
      executionId,
      seq,
      type: ev.type,
      at: at.toISOString(),
      actor: ev.actor,
      payload,
      ...(ev.stepId ? { stepId: ev.stepId } : {}),
      ...(ev.toolInvocationId ? { toolInvocationId: ev.toolInvocationId } : {}),
      ...(ev.resourceId ? { resourceId: ev.resourceId } : {}),
      ...(ev.visualCaptureId ? { visualCaptureId: ev.visualCaptureId } : {}),
      ...(ev.approvalRequestId ? { approvalRequestId: ev.approvalRequestId } : {}),
      ...(traceId ? { traceId } : {}),
    };
    // Contract check: a malformed event is a bug, never persisted.
    ExecutionEventSchema.parse(wire);
    await tx.insert(executionEvents).values({
      id,
      executionId,
      seq,
      type: ev.type,
      at,
      actor: ev.actor,
      payload,
      stepId: ev.stepId ?? null,
      toolInvocationId: ev.toolInvocationId ?? null,
      resourceId: ev.resourceId ?? null,
      visualCaptureId: ev.visualCaptureId ?? null,
      approvalRequestId: ev.approvalRequestId ?? null,
      traceId: traceId ?? null,
    });
    return wire;
  }

  private async publishSummaries(ids: Set<string>): Promise<void> {
    for (const id of ids) {
      const row = (await this.db.select().from(executions).where(eq(executions.id, id)).limit(1))[0];
      // Spec 003: conversation turns are not published on the `executions` topic (tasks only, FR-022)
      if (row && row.conversationId === null) this.realtime.publish("executions", { type: "execution.summary_changed", summary: toSummary(row) });
    }
  }
}
