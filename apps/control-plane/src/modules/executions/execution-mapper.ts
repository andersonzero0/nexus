import type { ExecutionDetail, ExecutionSummary, ExecutionUsage } from "@nexus/contracts";
import { pauseSupport } from "@nexus/domain";
import { executions } from "../../infra/db/schema/index.js";

export type ExecutionRow = typeof executions.$inferSelect;

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toSummary(r: ExecutionRow): ExecutionSummary {
  return {
    id: r.id,
    agent: { id: r.agentId, name: r.agentSnapshot.name },
    task: r.task,
    state: r.state as ExecutionSummary["state"],
    activity: r.activity as ExecutionSummary["activity"],
    startedAt: iso(r.startedAt),
    endedAt: iso(r.endedAt),
    createdAt: r.createdAt.toISOString(),
    durationMs: r.startedAt && r.endedAt ? Math.max(0, r.endedAt.getTime() - r.startedAt.getTime()) : null,
    estCostUsd: r.usage.estCostUsd,
  };
}

export const emptyUsage = (): ExecutionUsage => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, estCostUsd: null });

export function toDetail(r: ExecutionRow, pendingApprovals: string[] = [], conversation: ExecutionDetail["conversation"] = null, prompt: ExecutionDetail["prompt"] = null): ExecutionDetail {
  const pause = pauseSupport(r.agentSnapshot.providerKind);
  return {
    ...toSummary(r),
    stateReason: r.stateReason,
    result: r.result,
    error: r.error,
    limits: r.limits,
    usage: r.usage,
    stepCount: r.stepCount,
    resourceScope: r.resourceScope,
    pendingApprovals,
    activeResourceId: null,
    lastSeq: r.lastSeq,
    cancelRequestedAt: iso(r.cancelRequestedAt),
    pauseRequestedAt: iso(r.pauseRequestedAt),
    pauseSupported: pause.supported,
    pauseUnsupportedReason: pause.reason,
    ...(conversation ? { conversation } : {}),
    prompt,
  };
}
