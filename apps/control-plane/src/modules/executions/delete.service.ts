import { Inject, Injectable } from "@nestjs/common";
import { isTerminal } from "@nexus/domain";
import type { ExecutionState } from "@nexus/contracts";
import { eq, inArray } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database, type Tx } from "../../infra/db/client.js";
import { blobs, executionSteps, executions, toolInvocations, visualCaptures } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";

export type DeletedExecution = typeof executions.$inferSelect;

/**
 * Removes one finished execution and everything hanging off it (events, steps, tool calls, approvals, captures, blobs).
 * Audit records survive by design (no foreign key). Blob rows are marked due in the SAME transaction as the delete so a
 * crash before the files are removed leaves rows the retention sweep reclaims, never silent leaks (research R5).
 * Returns the deleted row, or `undefined` when it does not exist or is not finished.
 */
export async function deleteExecutionData(db: Database, store: BlobStore, id: string, inTx?: (tx: Tx, row: DeletedExecution) => Promise<void>): Promise<DeletedExecution | undefined> {
  const blobIds: string[] = [];
  const deleted = await db.transaction(async (tx) => {
    const row = (await tx.select().from(executions).where(eq(executions.id, id)).for("update").limit(1))[0];
    if (!row || !isTerminal(row.state as ExecutionState)) return undefined;
    const [caps, steps, calls] = await Promise.all([
      tx.select({ b: visualCaptures.blobId }).from(visualCaptures).where(eq(visualCaptures.executionId, id)),
      tx.select({ b: executionSteps.captureBlobId }).from(executionSteps).where(eq(executionSteps.executionId, id)),
      tx.select({ r: toolInvocations.resultBlobId, p: toolInvocations.paramsBlobId }).from(toolInvocations).where(eq(toolInvocations.executionId, id)),
    ]);
    for (const b of [...caps.map((x) => x.b), ...steps.map((x) => x.b), ...calls.flatMap((x) => [x.r, x.p])]) if (b) blobIds.push(b);
    if (inTx) await inTx(tx, row);
    if (blobIds.length > 0) await tx.update(blobs).set({ deleteAfter: new Date() }).where(inArray(blobs.id, blobIds));
    await tx.delete(executions).where(eq(executions.id, id));
    return row;
  });
  if (deleted) for (const b of blobIds) await store.delete(b); // file first, then row
  return deleted;
}

@Injectable()
export class DeleteExecutionService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  /** `DELETE /executions/:id`: 404 when it is not the owner's, 409 while it is not finished. */
  async deleteByUser(ownerId: string, id: string): Promise<void> {
    const row = (await this.db.select().from(executions).where(eq(executions.id, id)).limit(1))[0];
    if (!row || row.ownerId !== ownerId) throw notFound("Execution");
    // Spec 003: a turn belongs to its conversation; it goes with the conversation (`DELETE /conversations/:id`), never alone.
    if (row.conversationId !== null) throw new NexusError("PART_OF_CONVERSATION", "This execution is a turn of a conversation; delete the conversation instead", { context: { conversationId: row.conversationId } });
    if (!isTerminal(row.state as ExecutionState)) throw new NexusError("INVALID_TRANSITION", "Only a finished execution can be deleted; cancel it first", { context: { state: row.state } });
    const gone = await deleteExecutionData(this.db, this.blobs, id, (tx, r) =>
      this.audit.record({ actorKind: "user", actorId: ownerId, action: "execution.deleted", targetKind: "execution", targetId: id, executionId: id, outcome: "success", details: { agentId: r.agentId, state: r.state, reason: "user" } }, tx).then(() => undefined),
    );
    if (!gone) throw new NexusError("INVALID_TRANSITION", "The execution is no longer finished or was already deleted");
    this.realtime.publish("executions", { type: "execution.removed", executionId: id });
  }
}
