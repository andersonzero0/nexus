import { sql } from "drizzle-orm";
import type { Database } from "../../infra/db/client.js";

/** Wire shape of a persisted execution event (matches `ExecutionEventSchema`). */
export type WireEvent = Record<string, unknown> & { seq: number };

/** Port: where backfill reads persisted execution events from. */
export interface ExecutionEventSource {
  /** Events with `seq > afterSeq`, ascending, at most `limit`. */
  readAfter(executionId: string, afterSeq: number, limit: number): Promise<WireEvent[]>;
}

interface Row extends Record<string, unknown> {
  id: string;
  execution_id: string;
  seq: string | number;
  type: string;
  /** drizzle's pg driver returns raw timestamptz as an ISO-like string for `db.execute`. */
  at: Date | string;
  actor: string;
  payload: unknown;
  step_id: string | null;
  tool_invocation_id: string | null;
  resource_id: string | null;
  visual_capture_id: string | null;
  approval_request_id: string | null;
  trace_id: string | null;
}

export const rowToWireEvent = (r: Row): WireEvent => ({
  id: r.id,
  executionId: r.execution_id,
  seq: Number(r.seq),
  type: r.type,
  at: new Date(r.at).toISOString(),
  actor: r.actor,
  payload: r.payload,
  ...(r.step_id ? { stepId: r.step_id } : {}),
  ...(r.tool_invocation_id ? { toolInvocationId: r.tool_invocation_id } : {}),
  ...(r.resource_id ? { resourceId: r.resource_id } : {}),
  ...(r.visual_capture_id ? { visualCaptureId: r.visual_capture_id } : {}),
  ...(r.approval_request_id ? { approvalRequestId: r.approval_request_id } : {}),
  ...(r.trace_id ? { traceId: r.trace_id } : {}),
});

/**
 * Reads `nexus.execution_events` (created by the executions schema in US1). Until that table exists there is
 * nothing to backfill, so the source reports no events instead of failing.
 */
export class PgExecutionEventSource implements ExecutionEventSource {
  private tableChecked = false;

  constructor(private readonly db: Database) {}

  async readAfter(executionId: string, afterSeq: number, limit: number): Promise<WireEvent[]> {
    if (!this.tableChecked) {
      const res = await this.db.execute<{ present: boolean }>(sql`SELECT to_regclass('nexus.execution_events') IS NOT NULL AS present`);
      if (res.rows[0]?.present !== true) return [];
      this.tableChecked = true;
    }
    const res = await this.db.execute<Row>(sql`
      SELECT id, execution_id, seq, type, at, actor, payload, step_id, tool_invocation_id, resource_id,
             visual_capture_id, approval_request_id, trace_id
      FROM nexus.execution_events
      WHERE execution_id = ${executionId} AND seq > ${afterSeq}
      ORDER BY seq ASC
      LIMIT ${limit}`);
    return res.rows.map(rowToWireEvent);
  }
}

export const EXECUTION_EVENT_SOURCE = Symbol("NEXUS_EXECUTION_EVENT_SOURCE");

/** Port: where backfill reads persisted conversation events from (spec 003). */
export interface ConversationEventSource {
  /** Whether the conversation exists (single owner: a missing one answers `NOT_FOUND` on subscribe). */
  exists(conversationId: string): Promise<boolean>;
  /** Events with `seq > afterSeq`, ascending, at most `limit`. */
  readAfter(conversationId: string, afterSeq: number, limit: number): Promise<WireEvent[]>;
}

interface ConversationRow extends Record<string, unknown> {
  id: string;
  conversation_id: string;
  seq: string | number;
  type: string;
  at: Date | string;
  actor: string;
  turn_id: string | null;
  payload: unknown;
}

export const conversationRowToWireEvent = (r: ConversationRow): WireEvent => ({
  id: r.id,
  conversationId: r.conversation_id,
  seq: Number(r.seq),
  type: r.type,
  at: new Date(r.at).toISOString(),
  actor: r.actor,
  payload: r.payload,
  ...(r.turn_id ? { turnId: r.turn_id } : {}),
});

/** Reads `nexus.conversation_events` (insert-only; the same gap-free `seq` discipline as execution events). */
export class PgConversationEventSource implements ConversationEventSource {
  constructor(private readonly db: Database) {}

  async exists(conversationId: string): Promise<boolean> {
    const res = await this.db.execute<{ found: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM nexus.conversations WHERE id = ${conversationId}) AS found`);
    return res.rows[0]?.found === true;
  }

  async readAfter(conversationId: string, afterSeq: number, limit: number): Promise<WireEvent[]> {
    const res = await this.db.execute<ConversationRow>(sql`
      SELECT id, conversation_id, seq, type, at, actor, turn_id, payload
      FROM nexus.conversation_events
      WHERE conversation_id = ${conversationId} AND seq > ${afterSeq}
      ORDER BY seq ASC
      LIMIT ${limit}`);
    return res.rows.map(conversationRowToWireEvent);
  }
}

export const CONVERSATION_EVENT_SOURCE = Symbol("NEXUS_CONVERSATION_EVENT_SOURCE");
