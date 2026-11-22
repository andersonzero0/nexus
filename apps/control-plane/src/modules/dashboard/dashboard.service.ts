import { Inject, Injectable, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import type { Dashboard, DashboardEvent, DashboardMetrics, ExecutionEventType, ResourceStatus, Topic } from "@nexus/contracts";
import { RESOURCE_STATUSES } from "@nexus/contracts";
import { and, count, desc, eq, gte, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { agents, approvalRequests, environments, executionEvents, executions, resources } from "../../infra/db/schema/index.js";
import { ApprovalViewService } from "../approvals/approval-view.service.js";
import { toSummary } from "../executions/execution-mapper.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { registerDashboardTopic } from "../realtime/topics/dashboard.topic.js";

const ACTIVE = ["queued", "initializing", "running", "waiting_for_approval", "paused"] as const;
const FINISHED = ["completed", "failed", "cancelled", "interrupted"] as const;
const DAY_MS = 86_400_000;
const LIST_LIMIT = 10;
/** Topics whose changes can move a metric. */
const WATCHED: readonly Topic[] = ["executions", "approvals", "environments"];
const PUSH_DEBOUNCE_MS = 150;

/** Event types worth a line on the dashboard; step/model chatter is not. State changes are filtered by target state below. */
const NOTABLE: readonly ExecutionEventType[] = ["execution.error", "approval.requested", "tool.denied", "resource.unavailable", "tool.outcome_unknown", "limit.reached", "execution.state_changed"];
const NOTABLE_STATES = ["completed", "cancelled", "interrupted"] as const;

function summarize(type: string, payload: Record<string, unknown>): string {
  const s = (k: string): string => (typeof payload[k] === "string" ? (payload[k]) : "");
  switch (type) {
    case "execution.error": return `${s("code")}: ${s("message")}`;
    case "approval.requested": return `Waiting for your approval: ${s("operation")}`;
    case "tool.denied": return `Denied: ${s("reason")}`;
    case "resource.unavailable": return `A resource became unavailable: ${s("reason")}`;
    case "tool.outcome_unknown": return "A tool call's outcome is unknown";
    case "limit.reached": return `Limit reached: ${s("limit").replaceAll("_", " ")}`;
    case "execution.state_changed": {
      const to = s("to");
      return to === "completed" ? "Finished" : to === "cancelled" ? "Cancelled" : to === "interrupted" ? (s("reason") || "Interrupted by a restart or crash") : to;
    }
    default: return type;
  }
}

/** Platform state at a glance (T229, FR-060). Read-only aggregation over the existing tables; no new state. */
@Injectable()
export class DashboardService implements OnModuleInit, OnApplicationShutdown {
  private timer: NodeJS.Timeout | undefined;
  private last = "";

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(ApprovalViewService) private readonly approvals: ApprovalViewService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
  ) {}

  onModuleInit(): void {
    registerDashboardTopic(this.realtime, this);
    // Anything that moves a number arrives on one of these topics: coalesce bursts into a single metrics push.
    const subscriber = {
      deliver: (): void => {
        this.timer ??= setTimeout(() => {
          this.timer = undefined;
          void this.push();
        }, PUSH_DEBOUNCE_MS);
        this.timer.unref();
      },
    };
    for (const t of WATCHED) this.realtime.bus.subscribe(t, subscriber);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private async push(): Promise<void> {
    try {
      const metrics = await this.metrics();
      const key = JSON.stringify(metrics);
      if (key === this.last) return; // nothing a viewer could see changed
      this.last = key;
      this.realtime.publish("dashboard", { type: "dashboard.metrics", metrics });
    } catch {
      // a failed refresh must not break the writer that triggered it; the next change pushes again
    }
  }

  /** `ownerId` undefined = the whole platform (topic snapshot and pushes, same single-user scope as the other topics). */
  async metrics(ownerId?: string): Promise<DashboardMetrics> {
    const since = new Date(Date.now() - DAY_MS);
    const own = (col: Parameters<typeof eq>[0]): SQL | undefined => (ownerId ? eq(col, ownerId) : undefined);
    // Spec 003 (R11): the dashboard counts tasks only; conversation turns are chat, not executions of work.
    const task = isNull(executions.conversationId);
    const [[started], [active], [envs], [pending], ended] = await Promise.all([
      this.db.select({ n: count() }).from(executions).where(and(own(executions.ownerId), task, gte(executions.createdAt, since))),
      this.db.select({ n: count() }).from(executions).where(and(own(executions.ownerId), task, inArray(executions.state, [...ACTIVE]))),
      this.db.select({ n: count() }).from(environments).where(and(own(environments.ownerId), eq(environments.status, "running"))),
      this.db.select({ n: count() }).from(approvalRequests).where(and(own(approvalRequests.ownerId), eq(approvalRequests.status, "pending"))),
      this.db
        .select({ state: executions.state, n: count() })
        .from(executions)
        .where(and(own(executions.ownerId), task, inArray(executions.state, ["completed", "failed", "interrupted"]), gte(executions.endedAt, since)))
        .groupBy(executions.state),
    ]);
    const done = ended.find((e) => e.state === "completed")?.n ?? 0;
    const total = ended.reduce((n, e) => n + e.n, 0);
    return {
      executions24h: started?.n ?? 0,
      successRate24h: total === 0 ? null : done / total,
      activeExecutions: active?.n ?? 0,
      runningEnvironments: envs?.n ?? 0,
      pendingApprovals: pending?.n ?? 0,
    };
  }

  async get(ownerId: string): Promise<Dashboard> {
    const metrics = await this.metrics(ownerId);
    const [agentRows, activeRows, recentRows, envRows, resourceRows, pendingApprovals, eventRows] = await Promise.all([
      this.db.select({ status: agents.status, n: count() }).from(agents).where(and(eq(agents.ownerId, ownerId), isNull(agents.deletedAt))).groupBy(agents.status),
      this.db.select().from(executions).where(and(eq(executions.ownerId, ownerId), isNull(executions.conversationId), inArray(executions.state, [...ACTIVE]))).orderBy(desc(executions.createdAt), desc(executions.id)).limit(LIST_LIMIT),
      this.db.select().from(executions).where(and(eq(executions.ownerId, ownerId), isNull(executions.conversationId), inArray(executions.state, [...FINISHED]))).orderBy(desc(executions.createdAt), desc(executions.id)).limit(LIST_LIMIT),
      this.db.select({ id: environments.id, name: environments.name, status: environments.status }).from(environments).where(eq(environments.ownerId, ownerId)).orderBy(environments.name),
      this.db.select({ status: resources.status, n: count() }).from(resources).where(and(eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).groupBy(resources.status),
      this.approvals.list(ownerId, { status: "pending" }),
      this.db
        .select({ e: executionEvents, agentId: executions.agentId, snapshot: executions.agentSnapshot })
        .from(executionEvents)
        .innerJoin(executions, eq(executions.id, executionEvents.executionId))
        .where(
          and(
            eq(executions.ownerId, ownerId),
            inArray(executionEvents.type, [...NOTABLE]),
            // reply turns contribute only what the owner must notice about actions: tool.* and approval.* events (research R11)
            sql`(${executions.conversationId} IS NULL OR ${executionEvents.type} LIKE 'tool.%' OR ${executionEvents.type} LIKE 'approval.%')`,
            sql`(${executionEvents.type} <> 'execution.state_changed' OR ${executionEvents.payload}->>'to' IN (${sql.join(NOTABLE_STATES.map((s) => sql`${s}`), sql`, `)}))`,
          ),
        )
        .orderBy(desc(executionEvents.at), desc(executionEvents.seq))
        .limit(LIST_LIMIT),
    ]);
    const byAgent = (s: string): number => agentRows.find((a) => a.status === s)?.n ?? 0;
    const byStatus = Object.fromEntries(RESOURCE_STATUSES.map((s) => [s, resourceRows.find((r) => r.status === s)?.n ?? 0])) as Record<ResourceStatus, number>;
    const recentEvents: DashboardEvent[] = eventRows.map(({ e, agentId, snapshot }) => ({
      executionId: e.executionId,
      seq: e.seq,
      type: e.type,
      at: e.at.toISOString(),
      agent: { id: agentId, name: snapshot.name },
      summary: summarize(e.type, e.payload),
    }));
    return {
      metrics,
      agents: { total: agentRows.reduce((n, a) => n + a.n, 0), enabled: byAgent("enabled"), disabled: byAgent("disabled"), misconfigured: byAgent("misconfigured") },
      executions: { active: activeRows.map(toSummary), recent: recentRows.map(toSummary), last24h: metrics.executions24h, successRate24h: metrics.successRate24h },
      environments: { running: metrics.runningEnvironments, total: envRows.length, items: envRows.map((e) => ({ id: e.id, name: e.name, status: e.status as Dashboard["environments"]["items"][number]["status"] })) },
      resources: { total: resourceRows.reduce((n, r) => n + r.n, 0), byStatus },
      pendingApprovals,
      recentEvents,
    };
  }
}
