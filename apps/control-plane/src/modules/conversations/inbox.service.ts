import { Inject, Injectable } from "@nestjs/common";
import type { InboxRequest, InboxResponse, TranscriptEntry } from "@nexus/contracts";
import { and, asc, eq } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { conversationMessages, conversations, executions, transcriptEntries } from "../../infra/db/schema/index.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { ConversationEventsService } from "./conversation-events.service.js";

/**
 * `POST /internal/v1/executions/:id/inbox` (spec 003, contracts/runtime-gateway.md §4): the runtime asks, at a step boundary, for
 * the owner messages that arrived while it worked. Delivery and the transcript append are ONE transaction, so a message is in the
 * transcript exactly once and in order (FR-011, R3). The runtime only learns what the owner typed; it gains no authority.
 *
 * LOCK ORDER (R6): execution row first, then the conversation row.
 */
@Injectable()
export class InboxService {
  constructor(
    @Inject(EventWriterService) private readonly evWriter: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
  ) {}

  async deliver(execution: ExecutionRow, req: InboxRequest): Promise<InboxResponse> {
    return this.evWriter.run(async (ctx) => {
      // 1. the execution: a running, uncancelled REPLY turn held by the caller
      const row = await this.lifecycle.lock(ctx.tx, execution.id);
      if (row.conversationId === null || row.turnKind !== "reply") throw new NexusError("INVALID_TRANSITION", "Only a conversation reply turn has an inbox");
      if (row.state !== "running") throw new NexusError("INVALID_TRANSITION", `The turn is ${row.state}; nothing can be delivered to it`);
      if (req.runnerId !== undefined && row.runnerId !== req.runnerId) throw new NexusError("INVALID_TRANSITION", "The turn is held by another runner");
      if (row.cancelRequestedAt !== null) throw new NexusError("INVALID_TRANSITION", "The turn is being stopped; nothing can be delivered to it");
      // 2. the transcript must be where the runtime thinks it is
      if (row.transcriptVersion !== req.expectedVersion) throw new NexusError("VERSION_CONFLICT", "Transcript version mismatch", { context: { currentVersion: row.transcriptVersion } });

      // 3. the conversation, then its pending messages in acceptance order
      const conv = (await ctx.tx.select().from(conversations).where(eq(conversations.id, row.conversationId)).for("update").limit(1))[0];
      if (!conv) throw new NexusError("NOT_FOUND", "Conversation not found");
      const pending = await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending"))).orderBy(asc(conversationMessages.ordinal));
      if (pending.length === 0) return { version: row.transcriptVersion, entries: [], delivered: 0 };

      // 4. one `user` entry per message, in the transcript and in the turn's own timeline
      const now = new Date();
      const entries: TranscriptEntry[] = [];
      let version = row.transcriptVersion;
      for (const m of pending) {
        version += 1;
        const entry: TranscriptEntry = { role: "user", content: [{ type: "text", text: m.text }] };
        entries.push(entry);
        await ctx.tx.insert(transcriptEntries).values({ executionId: row.id, version, role: entry.role, content: entry.content });
        await ctx.tx.update(conversationMessages).set({ status: "delivered", turnId: row.id, deliveredStepIndex: req.stepIndex, deliveredAt: now }).where(eq(conversationMessages.id, m.id));
        await ctx.emit(row.id, { type: "conversation.message_delivered", actor: "user", payload: { messageId: m.id, ordinal: m.ordinal, text: m.text, stepIndex: req.stepIndex } });
      }
      // 5. bump the version, announce on the conversation stream
      await ctx.tx.update(executions).set({ transcriptVersion: version }).where(eq(executions.id, row.id));
      await this.events.append(ctx, conv.id, "message.delivered", "platform", { messageIds: pending.map((m) => m.id), turnId: row.id, stepIndex: req.stepIndex }, row.id);
      await ctx.tx.update(conversations).set({ lastActivityAt: now }).where(eq(conversations.id, conv.id));
      this.events.publishSummary(ctx, conv.id);
      return { version, entries, delivered: pending.length };
    });
  }
}
