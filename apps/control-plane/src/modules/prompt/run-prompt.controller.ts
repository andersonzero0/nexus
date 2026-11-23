import { Controller, Get, Inject, Param, Req } from "@nestjs/common";
import type { RunPromptRecord } from "@nexus/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { notFound } from "../../common/errors.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agentMemoryItems, conversationPromptFrames, executions } from "../../infra/db/schema/index.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { RunPromptRepository } from "./run-prompt.repository.js";

const IdPipe = new ZodValidationPipe(z.uuid());

/** `GET /executions/:id/prompt` (FR-007): what the model received for one task run or conversation turn. */
@Controller("executions/:id/prompt")
export class RunPromptController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
  ) {}

  @Get()
  async get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<RunPromptRecord> {
    const ownerId = req.session?.ownerId ?? "";
    const exec = (await this.db.select().from(executions).where(and(eq(executions.id, id), eq(executions.ownerId, ownerId))).limit(1))[0];
    if (!exec) throw notFound("Execution");
    const row = await this.runPrompts.findByExecution(this.db, id);
    if (!row) throw notFound("Prompt record");
    // memory refs are shown as the model saw them (m<ref>); an item removed since keeps its place with itemId null
    const items = row.memoryItemIds.length > 0 ? await this.db.select({ id: agentMemoryItems.id, ref: agentMemoryItems.refNo, type: agentMemoryItems.type }).from(agentMemoryItems).where(inArray(agentMemoryItems.id, [...row.memoryItemIds])) : [];
    const byId = new Map(items.map((i) => [i.id, i]));
    const frame = exec.conversationId ? (await this.db.select({ reason: conversationPromptFrames.refreshReason }).from(conversationPromptFrames).where(eq(conversationPromptFrames.conversationId, exec.conversationId)).limit(1))[0] : undefined;
    return {
      baseMode: row.baseMode,
      baseVersion: row.baseVersion,
      layers: [...row.layers.layers],
      totalTokens: row.layers.totalTokens,
      system: row.systemText,
      memory: row.memoryItemIds.flatMap((itemId) => {
        const i = byId.get(itemId);
        return i ? [{ ref: `m${String(i.ref)}`, type: i.type as "preference" | "lesson" | "fact", itemId }] : [];
      }),
      toolsSent: [...row.toolKeysSent],
      toolsFound: [...row.toolsFound],
      aids: [...row.aids],
      toolsLeftOut: [...row.toolsLeftOut],
      reductions: [...row.reductions],
      excerptChars: row.excerptChars,
      reminder: row.reminderSentAt && row.reminderKind ? { sentAt: row.reminderSentAt.toISOString(), kind: row.reminderKind } : null,
      frameRefresh: frame?.reason ?? null,
    };
  }
}
