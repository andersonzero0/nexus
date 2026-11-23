import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { LabelCreate, LabelView, OwnerLabel, QualityView } from "@nexus/contracts";
import { addCounters, aggregateKeyOf, compareVersions, dayIn, isTerminal, rowOf, uuidv7, ZERO_COUNTERS, type AggregateKey, type QualityCounters, type VersionedCounters } from "@nexus/domain";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { NexusError, notFound } from "../../common/errors.js";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agentQualityDaily, agents, executions, ownerLabels, userSettings } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";
import { AgentsService } from "../agents/agents.service.js";
import { AuditService } from "../audit/audit.service.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import { LifecycleService } from "../executions/lifecycle.service.js";
import { RunPromptRepository } from "../prompt/run-prompt.repository.js";

const LABEL_COLUMN = { invented: "labelInvented", done_without_doing: "labelDoneWithoutDoing", beyond_request: "labelBeyondRequest", other: "labelOther" } as const;
const hostTimezone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

type Delta = Partial<Record<keyof typeof agentQualityDaily.$inferInsert, number>>;

/**
 * Spec 004, US9 (FR-059–FR-062): automatic run signals and owner labels folded into retention-proof daily aggregates, and the view of
 * them. It fills the terminal-hook and agent-deleted registries; the executions and agents modules never import it.
 */
@Injectable()
export class QualityService implements OnModuleInit {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RedactionService) private readonly redaction: RedactionService,
    @Inject(LifecycleService) private readonly lifecycle: LifecycleService,
    @Inject(AgentsService) private readonly agents: AgentsService,
    @Inject(RunPromptRepository) private readonly runPrompts: RunPromptRepository,
  ) {}

  onModuleInit(): void {
    this.lifecycle.registerTerminalHook((ctx, row) => this.fold(ctx.tx, row));
    this.agents.onAgentDeleted(async (ctx, agentId) => {
      await ctx.tx.delete(ownerLabels).where(eq(ownerLabels.agentId, agentId));
      await ctx.tx.delete(agentQualityDaily).where(eq(agentQualityDaily.agentId, agentId));
    });
  }

  private async timezoneOf(ownerId: string, db: DbOrTx): Promise<string> {
    const s = (await db.select({ tz: userSettings.profileTimezone }).from(userSettings).where(eq(userSettings.ownerId, ownerId)).limit(1))[0];
    return s?.tz ?? hostTimezone();
  }

  private async bump(db: DbOrTx, key: AggregateKey, delta: Delta): Promise<void> {
    const cols = Object.keys(delta) as Array<keyof Delta>;
    const set: Record<string, unknown> = {};
    for (const c of cols) set[c] = sql`greatest(${sql.raw(`"agent_quality_daily"."${c.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)}"`)} + ${delta[c] ?? 0}, 0)`;
    await db
      .insert(agentQualityDaily)
      .values({ ...key, ...Object.fromEntries(cols.map((c) => [c, Math.max(delta[c] ?? 0, 0)])) })
      .onConflictDoUpdate({ target: [agentQualityDaily.agentId, agentQualityDaily.day, agentQualityDaily.baseMode, agentQualityDaily.baseVersion, agentQualityDaily.modelId], set });
  }

  private async keyOf(db: DbOrTx, row: { id: string; ownerId: string; agentId: string; endedAt: Date | null; agentSnapshot: { modelId: string | null } }): Promise<AggregateKey> {
    const run = await this.runPrompts.findByExecution(db, row.id);
    return aggregateKeyOf({
      agentId: row.agentId,
      endedAt: row.endedAt ?? new Date(),
      timezone: await this.timezoneOf(row.ownerId, db),
      run: run ? { baseMode: run.baseMode, baseVersion: run.baseVersion, modelId: run.modelId } : null,
      modelId: row.agentSnapshot.modelId ?? "unknown",
    });
  }

  /** The terminal hook: folds a run's counters once (`run_prompts.aggregated`); a run without a recorded prompt has no signals to fold. */
  async fold(tx: DbOrTx, row: ExecutionRow): Promise<void> {
    const run = await this.runPrompts.findByExecution(tx, row.id);
    if (!run || !(await this.runPrompts.markAggregated(tx, row.id))) return;
    const key = await this.keyOf(tx, row);
    await this.bump(tx, key, {
      runs: 1,
      runsNameRejection: run.nameRejections > 0 ? 1 : 0,
      nameRejections: run.nameRejections,
      runsEndedAfterFailure: run.reminderSentAt ? 1 : 0,
      runsRecovered: run.recovered ? 1 : 0,
      runsPermissionDenied: run.permissionDenials > 0 ? 1 : 0,
    });
  }

  private async ownedTerminal(ownerId: string, executionId: string, db: DbOrTx): Promise<typeof executions.$inferSelect> {
    const row = (await db.select().from(executions).where(and(eq(executions.id, executionId), eq(executions.ownerId, ownerId))).limit(1))[0];
    if (!row) throw notFound("Execution");
    return row;
  }

  async listLabels(ownerId: string, executionId: string): Promise<LabelView[]> {
    await this.ownedTerminal(ownerId, executionId, this.db);
    const rows = await this.db.select().from(ownerLabels).where(eq(ownerLabels.executionId, executionId)).orderBy(ownerLabels.createdAt);
    return rows.map((r) => ({ label: r.label as OwnerLabel, note: r.note, createdAt: r.createdAt.toISOString() }));
  }

  /** Adds a label (idempotent per execution and label) and counts it on the aggregate row of the run's key. */
  async addLabel(ownerId: string, executionId: string, body: LabelCreate): Promise<LabelView> {
    return this.db.transaction(async (tx) => {
      const exec = await this.ownedTerminal(ownerId, executionId, tx);
      if (!isTerminal(exec.state as never)) throw new NexusError("INVALID_TRANSITION", "A run can be labelled once it has ended.");
      const note = body.note === undefined ? null : this.redaction.redact(body.note).trim() || null;
      const inserted = await tx.insert(ownerLabels).values({ id: uuidv7(), executionId, agentId: exec.agentId, label: body.label, note }).onConflictDoNothing().returning();
      const row = inserted[0] ?? (await tx.select().from(ownerLabels).where(and(eq(ownerLabels.executionId, executionId), eq(ownerLabels.label, body.label))).limit(1))[0];
      if (!row) throw new Error("label vanished");
      if (inserted[0]) {
        await this.bump(tx, await this.keyOf(tx, exec), { [LABEL_COLUMN[body.label]]: 1 });
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "quality.label_added", targetKind: "execution", targetId: executionId, executionId, outcome: "success", details: { label: body.label, agentId: exec.agentId } }, tx);
      }
      return { label: row.label as OwnerLabel, note: row.note, createdAt: row.createdAt.toISOString() };
    });
  }

  async removeLabel(ownerId: string, executionId: string, label: OwnerLabel): Promise<void> {
    await this.db.transaction(async (tx) => {
      const exec = await this.ownedTerminal(ownerId, executionId, tx);
      const gone = await tx.delete(ownerLabels).where(and(eq(ownerLabels.executionId, executionId), eq(ownerLabels.label, label))).returning({ id: ownerLabels.id });
      if (gone.length === 0) return;
      await this.bump(tx, await this.keyOf(tx, exec), { [LABEL_COLUMN[label]]: -1 });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "quality.label_removed", targetKind: "execution", targetId: executionId, executionId, outcome: "success", details: { label, agentId: exec.agentId } }, tx);
    });
  }

  /** The quality view of an agent for a period of owner-zone days (default: the last 30). */
  async view(ownerId: string, agentId: string, q: { from?: string | undefined; to?: string | undefined }): Promise<QualityView> {
    const agent = (await this.db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, agentId), eq(agents.ownerId, ownerId))).limit(1))[0];
    if (!agent) throw notFound("Agent");
    const tz = await this.timezoneOf(ownerId, this.db);
    const to = q.to ?? dayIn(new Date(), tz);
    const from = q.from ?? dayIn(new Date(Date.parse(`${to}T12:00:00Z`) - 29 * 86_400_000), "UTC");
    if (from > to) throw new NexusError("VALIDATION_FAILED", "`from` must not be after `to`.");
    const rows = await this.db.select().from(agentQualityDaily).where(and(eq(agentQualityDaily.agentId, agentId), gte(agentQualityDaily.day, from), lte(agentQualityDaily.day, to)));
    const counters = (r: typeof rows[number]): QualityCounters => ({
      runs: r.runs, runsNameRejection: r.runsNameRejection, runsEndedAfterFailure: r.runsEndedAfterFailure, runsRecovered: r.runsRecovered, runsPermissionDenied: r.runsPermissionDenied,
      labelInvented: r.labelInvented, labelDoneWithoutDoing: r.labelDoneWithoutDoing, labelBeyondRequest: r.labelBeyondRequest, labelOther: r.labelOther,
    });
    const sum = (rs: typeof rows): QualityCounters => rs.reduce<QualityCounters>((acc, r) => addCounters(acc, counters(r)), ZERO_COUNTERS);
    const group = <K extends string>(keyOf: (r: typeof rows[number]) => K): Map<K, typeof rows> => {
      const m = new Map<K, typeof rows>();
      for (const r of rows) m.set(keyOf(r), [...(m.get(keyOf(r)) ?? []), r]);
      return m;
    };
    const byBase = [...group((r) => `${r.baseMode}|${String(r.baseVersion)}`).values()]
      .map((rs) => ({ ...rowOf(sum(rs)), baseMode: rs[0]?.baseMode ?? "unknown", baseVersion: rs[0]?.baseVersion ?? 0 }))
      .sort((a, b) => a.baseMode.localeCompare(b.baseMode) || a.baseVersion - b.baseVersion);
    const byModel = [...group((r) => r.modelId).values()].map((rs) => ({ ...rowOf(sum(rs)), modelId: rs[0]?.modelId ?? "unknown" })).sort((a, b) => a.modelId.localeCompare(b.modelId));
    // the version in use now: the agent's latest run in the period (rows of mode `unknown` never are "current")
    const latest = (await this.db.select({ id: executions.id }).from(executions).where(eq(executions.agentId, agentId)).orderBy(sql`${executions.createdAt} DESC`).limit(1))[0];
    const run = latest ? await this.runPrompts.findByExecution(this.db, latest.id) : undefined;
    const current = run ? { baseMode: run.baseMode, baseVersion: run.baseMode === "off" ? 0 : (run.baseVersion ?? 0) } : null;
    const versioned: VersionedCounters[] = byBase.length === 0 ? [] : [...group((r) => `${r.baseMode}|${String(r.baseVersion)}`).values()].map((rs) => ({ ...sum(rs), baseMode: rs[0]?.baseMode ?? "unknown", baseVersion: rs[0]?.baseVersion ?? 0 }));
    const cmp = compareVersions(versioned, current);
    return {
      period: { from, to },
      totals: rowOf(sum(rows)),
      byBase,
      byModel,
      current,
      comparison: cmp ? { current: rowOf(cmp.current), previous: cmp.previous ? rowOf(cmp.previous) : null, previousVersion: cmp.previousVersion } : null,
    };
  }
}
