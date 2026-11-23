import { uuidv7 } from "@nexus/domain";
import { and, eq, isNull, lt } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { isForeignKeyViolation } from "../../common/pg-errors.js";
import type { BlobStore } from "../../infra/blob/blob-store.js";
import type { Database } from "../../infra/db/client.js";
import { auditRecords, conversationHandoffs, conversations, executions, userSettings } from "../../infra/db/schema/index.js";
import { deleteExecutionData } from "../executions/delete.service.js";

/**
 * Removing a conversation (FR-023, FR-024, R12) without any running application: the control plane's service and the CLI
 * (`nexus retention:run`) share it. Refused while a turn is active or a handoff generates. Every turn goes through the blob-safe
 * `deleteExecutionData` (locking each turn's execution row first, R6), then the conversation row (messages, events and handoffs
 * cascade; the other side of a handoff link is set to null by the FK), with one `conversation.deleted` audit record.
 */
export async function removeConversation(db: Database, blobs: BlobStore, ownerId: string, conversationId: string, reason: "user" | "retention"): Promise<{ id: string; agentId: string }> {
  const conv = (await db.select().from(conversations).where(and(eq(conversations.id, conversationId), eq(conversations.ownerId, ownerId))).limit(1))[0];
  if (!conv) throw notFound("Conversation");
  if (conv.activeTurnId !== null) throw new NexusError("INVALID_TRANSITION", "The agent is replying; stop it before deleting the conversation");
  const generating = (await db.select({ id: conversationHandoffs.id }).from(conversationHandoffs).where(and(eq(conversationHandoffs.fromConversationId, conv.id), eq(conversationHandoffs.status, "generating"))).limit(1))[0];
  if (generating) throw new NexusError("INVALID_TRANSITION", "The agent is writing a handoff note; cancel it before deleting the conversation");

  const turns = await db.select({ id: executions.id }).from(executions).where(eq(executions.conversationId, conv.id));
  for (const t of turns) {
    const gone = await deleteExecutionData(db, blobs, t.id);
    if (!gone) throw new NexusError("INVALID_TRANSITION", "A turn of this conversation is still running; stop it before deleting the conversation");
  }
  try {
    await db.transaction(async (tx) => {
      const row = (await tx.select().from(conversations).where(eq(conversations.id, conv.id)).for("update").limit(1))[0];
      if (!row) return;
      await tx.insert(auditRecords).values({
        id: uuidv7(), actorKind: reason === "user" ? "user" : "platform", actorId: reason === "user" ? ownerId : null, action: "conversation.deleted", targetKind: "conversation", targetId: conv.id,
        outcome: "success", details: { agentId: conv.agentId, turns: turns.length, reason },
      });
      await tx.delete(conversations).where(eq(conversations.id, conv.id));
    });
  } catch (e) {
    // a message arrived between the check and the delete and started a new turn: nothing is half-deleted, the owner can try again
    if (isForeignKeyViolation(e)) throw new NexusError("INVALID_TRANSITION", "The conversation became active again; stop it and try again");
    throw e;
  }
  return { id: conv.id, agentId: conv.agentId };
}

/**
 * FR-024: a conversation is removed whole once its last activity is older than the owner's execution retention. One that is active again
 * or has a handoff being written is skipped and looked at again by the next pass. `remove` defaults to the shared function; the control
 * plane passes its own so the removal is also announced on the live topic.
 */
export async function retainConversationsOnce(
  db: Database,
  blobs: BlobStore,
  now: Date,
  remove: (ownerId: string, conversationId: string) => Promise<unknown> = (o, c) => removeConversation(db, blobs, o, c, "retention"),
): Promise<{ conversations: number }> {
  let removed = 0;
  const policies = await db.select({ owner: userSettings.ownerId, days: userSettings.retentionExecutionDays }).from(userSettings);
  for (const p of policies) {
    if (p.days === null) continue;
    const cutoff = new Date(now.getTime() - p.days * 86_400_000);
    const due = await db.select({ id: conversations.id }).from(conversations).where(and(eq(conversations.ownerId, p.owner), lt(conversations.lastActivityAt, cutoff), isNull(conversations.activeTurnId)));
    for (const c of due) {
      try {
        await remove(p.owner, c.id);
        removed++;
      } catch {
        // active again, or a handoff is being written: kept; the next pass looks again
      }
    }
  }
  return { conversations: removed };
}
