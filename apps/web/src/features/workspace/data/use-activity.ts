import { ExecutionDetailSchema, ExecutionEventSchema, type ExecutionDetail, type ExecutionEvent } from "@nexus/contracts";
import { useQueries } from "@tanstack/react-query";
import { z } from "zod";
import { useEffect, useMemo, useRef } from "react";
import type { ApprovalRequest } from "@nexus/contracts";
import { useApi } from "../../../app/providers";
import { useAnnounce } from "../../../shared/a11y/announcer";
import { celebrate } from "../../../shared/personality/celebrate";
import { useApprovals } from "../../approvals/api";
import { useExecutions } from "../../executions/api";
import { useExecutionsListLive } from "../../executions/live-cache";
import { EMPTY_LIVE, deriveLive, heldResources, idsNeedingDetail, isActiveState, type ExecutionLite, type LiveDetail, type LiveState } from "../model/activity";
import { useDebounced } from "./use-debounced";

export const DETAIL_DEBOUNCE_MS = 250;

const toLite = (d: ExecutionDetail, events: readonly ExecutionEvent[]): LiveDetail => ({ activeResourceId: d.activeResourceId, heldResourceIds: heldResources(events), pendingApprovals: d.pendingApprovals, pauseSupported: d.pauseSupported, pauseUnsupportedReason: d.pauseUnsupportedReason, pauseRequestedAt: d.pauseRequestedAt });

/**
 * Live work for the canvas. The `executions` topic carries no resource (gap G2), so for each non-terminal execution the detail and the
 * events are fetched again — debounced 250 ms, keyed by state and activity so only a real change refetches — to learn what it holds. Pending approvals
 * come from the approvals list, which the app layout keeps live from the `approvals` topic (pins within 2 s, FR-023).
 */
export interface WorkspaceActivity {
  readonly live: LiveState;
  readonly approvals: readonly ApprovalRequest[];
}

export function useWorkspaceActivity(): WorkspaceActivity {
  const api = useApi();
  useExecutionsListLive();
  const executions = useExecutions();
  const approvals = useApprovals({ status: "pending" });
  const items = executions.data?.items;
  const lite = useMemo<ExecutionLite[]>(() => (items ?? []).map((e) => ({ id: e.id, agent: e.agent, task: e.task, state: e.state, activity: e.activity, createdAt: e.createdAt })), [items]);
  const settled = useDebounced(lite, DETAIL_DEBOUNCE_MS);
  const wanted = useMemo(() => idsNeedingDetail(settled), [settled]);
  const details = useQueries({
    queries: wanted.map((id) => {
      const e = settled.find((x) => x.id === id);
      return {
        queryKey: ["executions", "canvas-detail", id, e?.state ?? "", e?.activity ?? ""] as const,
        queryFn: () => api.get(`/executions/${id}`, { schema: ExecutionDetailSchema }),
        staleTime: Number.POSITIVE_INFINITY,
      };
    }),
  });
  const events = useQueries({
    queries: wanted.map((id) => {
      const e = settled.find((x) => x.id === id);
      return {
        queryKey: ["executions", "canvas-events", id, e?.state ?? "", e?.activity ?? ""] as const,
        queryFn: () => api.get(`/executions/${id}/events`, { query: { afterSeq: 0, limit: 1000 }, schema: z.array(ExecutionEventSchema) }),
        staleTime: Number.POSITIVE_INFINITY,
      };
    }),
  });
  const eventsKey = events.map((q) => (q.data ? String(q.data.length) : "")).join("|");
  const detailKey = details.map((d) => (d.data ? `${d.data.id}:${d.data.activeResourceId ?? ""}:${String(d.data.pendingApprovals.length)}:${d.data.pauseRequestedAt ?? ""}` : "")).join("|");
  const live = useMemo(() => {
    if (!items) return EMPTY_LIVE;
    const map = new Map<string, LiveDetail>();
    details.forEach((d, i) => {
      if (d.data) map.set(d.data.id, toLite(d.data, events[i]?.data ?? []));
    });
    return deriveLive({ executions: lite, details: map, approvals: approvals.data ?? [] });
    // `details` is rebuilt every render; its content is covered by detailKey
  }, [items, lite, approvals.data, detailKey, eventsKey]);
  const pending = approvals.data;
  useActivityAnnouncements(items ? lite : null, pending ?? null);
  return { live, approvals: pending ?? [] };
}

/**
 * Screen-reader announcements for live work: "{Agent} started: {task}" / "{Agent} finished: {state}" (not every activity change) and an
 * ASSERTIVE "Approval needed: …" for a new approval request. The first load is not an event.
 */
function useActivityAnnouncements(executions: readonly ExecutionLite[] | null, approvals: readonly ApprovalRequest[] | null): void {
  const { polite, assertive } = useAnnounce();
  const seenStates = useRef<Map<string, string> | null>(null);
  const seenApprovals = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!executions) return;
    const before = seenStates.current;
    seenStates.current = new Map(executions.map((e) => [e.id, e.state]));
    if (!before) return;
    for (const e of executions) {
      const old = before.get(e.id);
      if (old === undefined && isActiveState(e.state)) polite(`${e.agent.name} started: ${e.task.slice(0, 80)}`);
      else if (old !== undefined && isActiveState(old as ExecutionLite["state"]) && !isActiveState(e.state)) {
        polite(`${e.agent.name} finished: ${e.state.replaceAll("_", " ")}`);
        if (e.state === "completed") celebrate("task");
      }
    }
  }, [executions, polite]);
  useEffect(() => {
    if (!approvals) return;
    const before = seenApprovals.current;
    seenApprovals.current = new Set(approvals.map((a) => a.id));
    if (!before) return;
    for (const a of approvals) if (!before.has(a.id)) assertive(`Approval needed: ${a.agent.name} wants to ${a.operation}${a.resource ? ` on ${a.resource.name}` : ""}`);
  }, [approvals, assertive]);
}
