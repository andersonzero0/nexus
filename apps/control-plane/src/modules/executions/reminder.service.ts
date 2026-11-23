import { Inject, Injectable } from "@nestjs/common";
import type { ReminderRequest, ReminderResponse, TranscriptEntry } from "@nexus/contracts";
import { classifyOutcome, reminderText, remainingLimits, type CallStatus } from "@nexus/domain";
import { and, desc, eq, inArray } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { executionEvents, executions, toolInvocations, transcriptEntries } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { RunPromptRepository } from "../prompt/run-prompt.repository.js";
import { EventWriterService } from "./event-writer.service.js";
import { LifecycleService } from "./lifecycle.service.js";

/**
 * The one platform reminder of a run (spec 004, FR-048, runtime-gateway.md §3). When the model is about to end on a failed or denied
 * action, the runtime asks here; if the rules allow it a single platform-owned `user` entry is appended to the caller's own transcript
 * and a `platform.reminder` event is written. It reads no grant and changes none: only a note moves into the transcript.
 */
@Injectable()
export class ReminderService {
  constructor(
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  async remind(executionId: string, req: ReminderRequest): Promise<ReminderResponse> {
    return this.events.run(async (ctx): Promise<ReminderResponse> => {
      const row = await this.lifecycle.lock(ctx.tx, executionId);
      if (row.runnerId !== req.runnerId) throw new NexusError("NOT_CLAIMABLE", "The execution is held by another runner");
      // 1. only a running execution that nobody asked to stop
      if (row.state !== "running" || row.cancelRequestedAt !== null || row.pauseRequestedAt !== null) return { sent: false };
      // 2. enabled for this run and not sent yet (a retry after the commit lands here)
      const run = await this.runPrompts.findByExecution(ctx.tx, executionId);
      if (!run || !run.remindersEnabled || run.reminderSentAt !== null) return { sent: false };
      // 3. there is still room for one more step
      const rem = remainingLimits({ limits: row.limits, stepsCompleted: row.stepCount, startedAt: row.startedAt ?? row.createdAt, now: new Date(), spendUsd: row.usage.estCostUsd ?? 0 });
      if (rem.stepsLeft <= 0 || rem.secondsLeft <= 0 || (rem.spendLeftUsd !== null && rem.spendLeftUsd <= 0)) return { sent: false };
      // 4. the last finished call failed or was denied, with no later success
      const last = (
        await ctx.tx
          .select({ id: toolInvocations.id, status: toolInvocations.status, error: toolInvocations.error })
          .from(toolInvocations)
          .where(and(eq(toolInvocations.executionId, executionId), inArray(toolInvocations.status, ["succeeded", "failed", "denied", "rejected"])))
          .orderBy(desc(toolInvocations.endedAt), desc(toolInvocations.requestedAt))
          .limit(1)
      )[0];
      if (!last || last.status === "succeeded") return { sent: false };
      const code = last.status === "failed" ? (last.error?.code ?? "TOOL_ERROR") : await this.denialCode(ctx.tx, last.id);
      // an approval the owner rejected (or that expired) is a denial like any other: the agent must not try it again
      const kind = classifyOutcome((last.status === "rejected" ? "denied" : last.status) as CallStatus, code);
      if (kind === null) return { sent: false };
      // 5. the runtime must hold the latest transcript
      if (row.transcriptVersion !== req.expectedVersion) throw new NexusError("VERSION_CONFLICT", "Transcript version mismatch", { context: { currentVersion: row.transcriptVersion } });
      // 6. append the note and say so
      const text = reminderText(kind, code);
      const entry: TranscriptEntry = { role: "user", content: [{ type: "text", text }] };
      const version = row.transcriptVersion + 1;
      await ctx.tx.insert(transcriptEntries).values({ executionId, version, role: entry.role, content: this.redaction.redactJson(entry.content) });
      await ctx.tx.update(executions).set({ transcriptVersion: version }).where(eq(executions.id, executionId));
      await this.runPrompts.markReminder(ctx.tx, executionId, kind, new Date());
      await ctx.emit(executionId, { type: "platform.reminder", actor: "platform", payload: { kind, code, text } });
      return { sent: true, version, entry, kind };
    });
  }

  /** The code of a denial: kept in the `tool.denied` event written with the denial. */
  private async denialCode(tx: Parameters<Parameters<EventWriterService["run"]>[0]>[0]["tx"], invocationId: string): Promise<string> {
    const ev = (await tx.select({ payload: executionEvents.payload }).from(executionEvents).where(and(eq(executionEvents.toolInvocationId, invocationId), eq(executionEvents.type, "tool.denied"))).orderBy(desc(executionEvents.seq)).limit(1))[0];
    const code = ev?.payload["code"];
    return typeof code === "string" ? code : "NOT_AUTHORIZED";
  }
}
