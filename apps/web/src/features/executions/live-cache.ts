import { ExecutionEventSchema, type ExecutionDetail, type ExecutionEvent } from "@nexus/contracts";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useWs } from "../../app/providers";
import { executionKeys } from "./api";

/** Merge by `seq`: de-duplicates replays/backfill and keeps the timeline ordered (websocket-protocol rule on seq). */
export function mergeEvents(existing: readonly ExecutionEvent[], incoming: readonly ExecutionEvent[]): ExecutionEvent[] {
  const bySeq = new Map<number, ExecutionEvent>();
  for (const e of existing) bySeq.set(e.seq, e);
  for (const e of incoming) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

/** Folds one event into the cached detail so state, activity and result update without a refetch. */
export function applyEventToDetail(detail: ExecutionDetail, event: ExecutionEvent): ExecutionDetail {
  if (event.seq <= detail.lastSeq) return detail;
  const next: ExecutionDetail = { ...detail, lastSeq: event.seq };
  switch (event.type) {
    case "execution.state_changed":
      next.state = event.payload.to;
      // a pause request lives until the execution pauses, resumes or ends
      if (event.payload.to !== "running") next.pauseRequestedAt = null;
      next.activity = event.payload.activity;
      next.stateReason = event.payload.reason ?? null;
      if (event.payload.to === "running" && !next.startedAt) next.startedAt = event.at;
      if (["completed", "failed", "cancelled", "interrupted"].includes(event.payload.to)) next.endedAt = event.at;
      break;
    case "execution.activity_changed":
      next.activity = event.payload.activity;
      break;
    case "step.started":
      next.stepCount = Math.max(next.stepCount, event.payload.index + 1);
      break;
    case "execution.result":
      next.result = event.payload.result;
      break;
    case "approval.requested":
      if (!next.pendingApprovals.includes(event.payload.approvalRequestId)) next.pendingApprovals = [...next.pendingApprovals, event.payload.approvalRequestId];
      break;
    case "approval.decided":
      next.pendingApprovals = next.pendingApprovals.filter((id) => id !== event.payload.approvalRequestId);
      break;
    case "warning":
      if (event.payload.code === "PAUSE_REQUESTED") next.pauseRequestedAt = event.at;
      break;
    case "execution.error":
      next.error = { code: event.payload.code, message: event.payload.message };
      break;
    default:
      break;
  }
  return next;
}

export function applyExecutionEvent(qc: QueryClient, executionId: string, raw: unknown): void {
  const parsed = ExecutionEventSchema.safeParse(raw);
  if (!parsed.success) return;
  const event = parsed.data;
  qc.setQueryData<ExecutionEvent[]>(executionKeys.events(executionId), (old) => mergeEvents(old ?? [], [event]));
  qc.setQueryData<ExecutionDetail>(executionKeys.detail(executionId), (old) => (old ? applyEventToDetail(old, event) : old));
  if (event.type === "execution.state_changed") {
    void qc.invalidateQueries({ queryKey: executionKeys.list });
    void qc.invalidateQueries({ queryKey: executionKeys.history });
  }
}

/** Live timeline for one execution: subscribes to `execution:<id>`; the server backfills and the client de-duplicates by seq. */
export function useExecutionLive(executionId: string): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(() => {
    return ws.subscribe(`execution:${executionId}`, (event) => { applyExecutionEvent(qc, executionId, event); });
  }, [ws, qc, executionId]);
}

/** Keeps execution lists fresh from the `executions` topic. */
export function useExecutionsListLive(): void {
  const ws = useWs();
  const qc = useQueryClient();
  useEffect(() => {
    return ws.subscribe("executions", () => {
      void qc.invalidateQueries({ queryKey: executionKeys.list });
      void qc.invalidateQueries({ queryKey: executionKeys.history });
    });
  }, [ws, qc]);
}
