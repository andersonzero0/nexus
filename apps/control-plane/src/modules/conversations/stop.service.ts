import { Inject, Injectable } from "@nestjs/common";
import type { ExecutionState, StopConversationResponse } from "@nexus/contracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import { conversationMessages, conversations } from "../../infra/db/schema/index.js";
import { CancelService } from "../executions/cancel.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { ConversationsQueryService } from "./conversations-query.service.js";

/**
 * Stop (spec 003, FR-016): the owner takes the wheel. In ONE transaction the pending messages are discarded and the active turn's
 * cancel is requested, so nothing can start in between and no tool call begins after Stop (SC-003). The texts go back to the owner.
 *
 * LOCK ORDER (R6): the active turn's execution row first, then the conversation row — the same order as the terminal hook, `/inbox`
 * and `completeStep`. We read the active turn without a lock, take the locks in that order, and re-check; if the turn changed
 * meanwhile (it ended, or its end handed the pending messages to a new turn) we go once more with the fresh state.
 */
@Injectable()
export class StopService {
  constructor(
    @Inject(EventWriterService) private readonly evWriter: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(CancelService) private readonly cancel: CancelService,
    @Inject(ConversationEventsService) private readonly events: ConversationEventsService,
    @Inject(ConversationsQueryService) private readonly queries: ConversationsQueryService,
  ) {}

  async stop(ownerId: string, conversationId: string): Promise<StopConversationResponse> {
    const first = await this.queries.owned(ownerId, conversationId);
    let activeId = first.activeTurnId;
    for (let attempt = 0; ; attempt += 1) {
      const result = await this.evWriter.run(async (ctx) => {
        const exec = activeId ? await this.lifecycle.lock(ctx.tx, activeId) : null;
        const conv = (await ctx.tx.select().from(conversations).where(eq(conversations.id, conversationId)).for("update").limit(1))[0];
        if (!conv) return { retry: false as const, discarded: [], turn: null, signal: false };
        if (conv.activeTurnId !== activeId && attempt === 0) return { retry: true as const, next: conv.activeTurnId };

        const pending = await ctx.tx.select().from(conversationMessages).where(and(eq(conversationMessages.conversationId, conv.id), eq(conversationMessages.status, "pending"))).orderBy(asc(conversationMessages.ordinal));
        if (pending.length > 0) {
          await ctx.tx.update(conversationMessages).set({ status: "discarded", discardedAt: new Date() }).where(inArray(conversationMessages.id, pending.map((m) => m.id)));
          await this.events.append(ctx, conv.id, "messages.discarded", "user", { messageIds: pending.map((m) => m.id), reason: "stopped" });
          this.events.publishSummary(ctx, conv.id);
        }
        let turn: { id: string; state: ExecutionState } | null = null;
        let signal = false;
        const live = exec !== null && conv.activeTurnId === exec.id ? exec : null;
        if (live) {
          const cancelled = await this.cancel.cancelLocked(ctx, ownerId, live);
          turn = { id: live.id, state: cancelled.state };
          signal = cancelled.signal;
        }
        return { retry: false as const, discarded: pending.map((m) => ({ id: m.id, text: m.text })), turn, signal };
      });
      if (result.retry) {
        activeId = result.next;
        continue;
      }
      if (result.signal && result.turn) await this.cancel.signalCancel(result.turn.id);
      return { discarded: result.discarded, turn: result.turn };
    }
  }
}
