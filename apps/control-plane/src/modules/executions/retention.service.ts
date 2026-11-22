import { Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import { and, eq, inArray, isNull, lte } from "drizzle-orm";
import { uuidv7 } from "@nexus/domain";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { auditRecords, blobs, executions, userSettings, visualCaptures } from "../../infra/db/schema/index.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { deleteExecutionData } from "./delete.service.js";

export interface RetentionResult {
  /** Whole executions removed (events, steps, tool calls, captures, blobs). */
  readonly executions: number;
  /** Visual captures whose `delete_after` passed. */
  readonly visualCaptures: number;
  /** Model-call captures whose `delete_after` passed. */
  readonly modelCaptures: number;
  /** Any other expired blobs (stray tool output past its deadline). */
  readonly otherBlobs: number;
  /** Files without a row / rows without a file reclaimed by the orphan sweeper. */
  readonly orphanFiles: number;
  readonly orphanRows: number;
}

const TERMINAL = ["completed", "failed", "cancelled", "interrupted"] as const;

/**
 * Retention (T218, FR-053/054): `retention_execution_days`, `retention_visual_days` and `retention_model_capture_days` are
 * applied by deadlines: captures and blobs carry their own `delete_after`; finished executions are removed once
 * `ended_at + retention_execution_days` has passed (or their own `delete_after`). Active executions are never touched.
 * Pure over (db, store) so the CLI can run it without booting the HTTP server.
 */
/** Extra retention work registered by feature modules (spec 003: whole-conversation retention); returns what it removed. */
export type RetentionPass = (now: Date) => Promise<{ readonly conversations: number }>;

export async function runRetention(db: Database, store: BlobStore, now: Date = new Date(), onExecutionRemoved?: (id: string) => void): Promise<RetentionResult> {
  // 1. executions: per owner policy, then explicit deadlines. Conversation turns are skipped (spec 003): a conversation is removed
  //    whole by its own retention pass (registered by the conversations module), never turn by turn.
  let removedExecutions = 0;
  const policies = await db.select({ owner: userSettings.ownerId, days: userSettings.retentionExecutionDays }).from(userSettings);
  const due = new Set<string>();
  for (const p of policies) {
    if (p.days === null) continue;
    const cutoff = new Date(now.getTime() - p.days * 86_400_000);
    for (const r of await db.select({ id: executions.id }).from(executions).where(and(eq(executions.ownerId, p.owner), isNull(executions.conversationId), inArray(executions.state, [...TERMINAL]), lte(executions.endedAt, cutoff)))) due.add(r.id);
  }
  for (const r of await db.select({ id: executions.id }).from(executions).where(and(isNull(executions.conversationId), inArray(executions.state, [...TERMINAL]), lte(executions.deleteAfter, now)))) due.add(r.id);
  for (const id of due) {
    const gone = await deleteExecutionData(db, store, id, async (tx, row) => {
      await tx.insert(auditRecords).values({
        id: uuidv7(), actorKind: "platform", action: "execution.deleted", targetKind: "execution", targetId: id, executionId: id, outcome: "success",
        details: { agentId: row.agentId, state: row.state, reason: "retention" },
      });
    });
    if (gone) {
      removedExecutions++;
      onExecutionRemoved?.(id);
    }
  }

  // 2. visual captures past their deadline: rows first (they reference the blob), then the blob (file, then row)
  const expiredShots = await db.select({ id: visualCaptures.id, blobId: visualCaptures.blobId }).from(visualCaptures).where(lte(visualCaptures.deleteAfter, now));
  if (expiredShots.length > 0) {
    await db.delete(visualCaptures).where(inArray(visualCaptures.id, expiredShots.map((s) => s.id)));
    for (const s of expiredShots) await store.delete(s.blobId);
  }

  // 3. remaining expired blobs: model captures (steps lose their pointer through ON DELETE SET NULL) and the rest
  const expired = await db.select({ id: blobs.id, kind: blobs.kind }).from(blobs).where(and(lte(blobs.deleteAfter, now)));
  let modelCaptures = 0;
  let otherBlobs = 0;
  for (const b of expired) {
    await store.delete(b.id);
    if (b.kind === "model_capture") modelCaptures++;
    else otherBlobs++;
  }

  // 4. orphans: files nobody owns, rows whose file is gone
  const orphans = await store.sweepOrphans();
  return { executions: removedExecutions, visualCaptures: expiredShots.length, modelCaptures, otherBlobs, orphanFiles: orphans.files, orphanRows: orphans.rows };
}

export const RETENTION_FIRST_RUN_MS = 60_000;
export const RETENTION_INTERVAL_MS = 3_600_000;

@Injectable()
export class RetentionService implements OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;
  private readonly passes: RetentionPass[] = [];

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  onApplicationBootstrap(): void {
    const tick = (): void => {
      void this.run().catch(() => undefined);
    };
    this.first = setTimeout(() => {
      tick();
      this.timer = setInterval(tick, RETENTION_INTERVAL_MS);
      this.timer.unref();
    }, RETENTION_FIRST_RUN_MS);
    this.first.unref();
  }

  onApplicationShutdown(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
  }

  /** Spec 003: the conversations module registers whole-conversation retention here (executions never import it). */
  registerPass(pass: RetentionPass): void {
    this.passes.push(pass);
  }

  async run(now: Date = new Date()): Promise<RetentionResult> {
    // conversation passes first: removing a conversation deletes its turns and their blobs before the generic sweeps run
    for (const pass of this.passes) await pass(now);
    return runRetention(this.db, this.blobs, now, (executionId) => {
      this.realtime.publish("executions", { type: "execution.removed", executionId });
    });
  }
}

