import type { Activity, ApprovalRequest, ExecutionEvent, ExecutionState } from "@nexus/contracts";

/** Live work on the canvas (FR-021..023, gap G2): derived only from `GET /executions`, `GET /executions/:id` and `GET /approvals`. */
export const ACTIVE_STATES: readonly ExecutionState[] = ["queued", "initializing", "running", "waiting_for_approval", "paused"];
export const isActiveState = (s: ExecutionState): boolean => ACTIVE_STATES.includes(s);

export interface ExecutionLite {
  readonly id: string;
  readonly agent: { readonly id: string; readonly name: string };
  readonly task: string;
  readonly state: ExecutionState;
  readonly activity: Activity;
  readonly createdAt: string;
}

/**
 * The part of `GET /executions/:id` the canvas needs, plus the resources the execution holds. `activeResourceId` of the 001 backend is
 * always `null`, so what is "in use" comes from the execution's `resource.acquired` / `resource.released` events and from its pending
 * approvals (gap G2, contracts/backend-usage.md).
 */
export interface LiveDetail {
  readonly activeResourceId: string | null;
  /** Resources acquired and not yet released by this execution. */
  readonly heldResourceIds: readonly string[];
  readonly pendingApprovals: readonly string[];
  readonly pauseSupported: boolean;
  readonly pauseUnsupportedReason: string | null;
  readonly pauseRequestedAt: string | null;
}

export interface AgentActivity {
  readonly executionId: string;
  readonly task: string;
  readonly state: ExecutionState;
  readonly activity: Activity;
  readonly detail: LiveDetail | null;
}

/** Approval requests waiting on one block or port; one pin per group, with a count when there are several. */
export interface PinGroup {
  readonly approvalIds: readonly string[];
  readonly count: number;
  /** Accessible name: "Approval needed: {operation} by {agent}" (several ⇒ a count). */
  readonly label: string;
}

export interface LiveState {
  readonly activityByAgent: ReadonlyMap<string, AgentActivity>;
  /** Resource ids some live execution is using right now (cleared when the execution ends). */
  readonly inUse: ReadonlySet<string>;
  /** `${agentId}:${resourceId}` pairs in use: only the line of the agent that is working turns busy. */
  readonly busyPairs: ReadonlySet<string>;
  readonly pinsByAgent: ReadonlyMap<string, PinGroup>;
  readonly pinsByResource: ReadonlyMap<string, PinGroup>;
}

/** Resources an execution holds right now: acquired and not released, in event order. */
export function heldResources(events: readonly ExecutionEvent[]): string[] {
  const held = new Set<string>();
  for (const e of [...events].sort((a, b) => a.seq - b.seq)) {
    if (e.type === "resource.acquired") held.add(e.payload.resourceId);
    else if (e.type === "resource.released") held.delete(e.payload.resourceId);
  }
  return [...held];
}

export const EMPTY_LIVE: LiveState = { activityByAgent: new Map(), inUse: new Set(), busyPairs: new Set(), pinsByAgent: new Map(), pinsByResource: new Map() };

const pinGroup = (list: readonly ApprovalRequest[], scope: "agent" | "resource"): PinGroup => {
  const first = list[0];
  const label =
    list.length === 1 && first
      ? `Approval needed: ${first.operation} by ${first.agent.name}`
      : scope === "agent"
        ? `${String(list.length)} approvals needed by ${first?.agent.name ?? "this agent"}`
        : `${String(list.length)} approvals needed on ${first?.resource?.name ?? "this resource"}`;
  return { approvalIds: list.map((a) => a.id), count: list.length, label };
};

export function derivePins(approvals: readonly ApprovalRequest[]): { byAgent: Map<string, PinGroup>; byResource: Map<string, PinGroup> } {
  const pending = approvals.filter((a) => a.status === "pending");
  const byAgent = new Map<string, ApprovalRequest[]>();
  const byResource = new Map<string, ApprovalRequest[]>();
  for (const a of pending) {
    byAgent.set(a.agent.id, [...(byAgent.get(a.agent.id) ?? []), a]);
    if (a.resource) byResource.set(a.resource.id, [...(byResource.get(a.resource.id) ?? []), a]);
  }
  return {
    byAgent: new Map([...byAgent].map(([k, v]) => [k, pinGroup(v, "agent")])),
    byResource: new Map([...byResource].map(([k, v]) => [k, pinGroup(v, "resource")])),
  };
}

/**
 * Folds executions, their (debounced) details and the pending approvals into what the canvas shows. An agent's activity is its newest
 * non-terminal execution; "in use" comes from that execution's `activeResourceId`; terminal executions contribute nothing, so marks clear.
 */
export function deriveLive(input: { executions: readonly ExecutionLite[]; details: ReadonlyMap<string, LiveDetail>; approvals: readonly ApprovalRequest[] }): LiveState {
  const active = input.executions.filter((e) => isActiveState(e.state)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  const activityByAgent = new Map<string, AgentActivity>();
  const inUse = new Set<string>();
  const busyPairs = new Set<string>();
  for (const e of active) {
    const detail = input.details.get(e.id) ?? null;
    if (!activityByAgent.has(e.agent.id)) activityByAgent.set(e.agent.id, { executionId: e.id, task: e.task, state: e.state, activity: e.activity, detail });
    // a request waiting for the person is on a resource that is in use by this execution
    const waiting = input.approvals.filter((a) => a.status === "pending" && a.executionId === e.id && a.resource !== null).map((a) => a.resource?.id ?? "");
    const used = new Set<string>([...(detail?.heldResourceIds ?? []), ...(detail?.activeResourceId ? [detail.activeResourceId] : []), ...waiting]);
    for (const id of used) {
      inUse.add(id);
      busyPairs.add(`${e.agent.id}:${id}`);
    }
  }
  const pins = derivePins(input.approvals);
  return { activityByAgent, inUse, busyPairs, pinsByAgent: pins.byAgent, pinsByResource: pins.byResource };
}

/** A pin can be acted on only while the workspace is up to date and the request is still pending in the latest data. */
export const pinActionable = (approvalId: string, pending: ReadonlySet<string>, stale: boolean): boolean => !stale && pending.has(approvalId);

/** Ids of executions whose detail the canvas needs: the non-terminal ones. */
export const idsNeedingDetail = (executions: readonly ExecutionLite[]): string[] => executions.filter((e) => isActiveState(e.state)).map((e) => e.id);

const MAX_TASK = 60;
export const truncateTask = (task: string): string => (task.length > MAX_TASK ? `${task.slice(0, MAX_TASK - 1).trimEnd()}…` : task);
