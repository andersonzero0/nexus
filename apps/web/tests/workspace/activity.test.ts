// @vitest-environment jsdom
import type { ApprovalRequest } from "@nexus/contracts";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDebounced } from "../../src/features/workspace/data/use-debounced";
import { deriveLive, heldResources, idsNeedingDetail, pinActionable, truncateTask, type ExecutionLite, type LiveDetail } from "../../src/features/workspace/model/activity";
import { ids } from "./fixtures";

const exec = (n: number, agentN: number, over: Partial<ExecutionLite> = {}): ExecutionLite => ({ id: `0192f0a2-7d6e-7c3a-8b1e-${(0x700 + n).toString(16).padStart(12, "0")}`, agent: { id: ids.agent(agentN), name: `Agent ${String(agentN)}` }, task: "do the thing", state: "running", activity: "executing", createdAt: `2026-11-17T12:00:0${String(n)}.000Z`, ...over });
const detail = (over: Partial<LiveDetail> = {}): LiveDetail => ({ activeResourceId: null, heldResourceIds: [], pendingApprovals: [], pauseSupported: true, pauseUnsupportedReason: null, pauseRequestedAt: null, ...over });
const approval = (n: number, agentN: number, resourceN: number, over: Partial<ApprovalRequest> = {}): ApprovalRequest =>
  ({ id: `0192f0a2-7d6e-7c3a-8b1e-${(0x800 + n).toString(16).padStart(12, "0")}`, status: "pending", operation: "desktop.mouse", agent: { id: ids.agent(agentN), name: `Agent ${String(agentN)}` }, resource: { id: ids.res(resourceN), name: `Resource ${String(resourceN)}`, type: "desktop" }, ...over }) as unknown as ApprovalRequest;

describe("deriveLive (T104)", () => {
  it("a running execution marks its agent's activity and the resource it uses as in use; the pair is busy", () => {
    const e = exec(1, 1);
    const live = deriveLive({ executions: [e], details: new Map([[e.id, detail({ activeResourceId: ids.res(1) })]]), approvals: [] });
    expect(live.activityByAgent.get(ids.agent(1))).toMatchObject({ executionId: e.id, activity: "executing" });
    expect(live.inUse.has(ids.res(1))).toBe(true);
    expect(live.busyPairs.has(`${ids.agent(1)}:${ids.res(1)}`)).toBe(true);
    expect(live.busyPairs.has(`${ids.agent(2)}:${ids.res(1)}`)).toBe(false); // another agent's line is not busy
  });

  it("a terminal execution clears the marks", () => {
    const e = exec(1, 1, { state: "completed", activity: "finished" });
    const live = deriveLive({ executions: [e], details: new Map([[e.id, detail({ activeResourceId: ids.res(1) })]]), approvals: [] });
    expect(live.activityByAgent.size).toBe(0);
    expect(live.inUse.size).toBe(0);
  });

  it("an agent shows its newest non-terminal execution", () => {
    const older = exec(1, 1, { task: "old" });
    const newer = exec(2, 1, { task: "new" });
    expect(deriveLive({ executions: [older, newer], details: new Map(), approvals: [] }).activityByAgent.get(ids.agent(1))?.task).toBe("new");
  });

  it("pins are grouped by agent and by resource; several on one place make ONE pin with a count", () => {
    const live = deriveLive({ executions: [], details: new Map(), approvals: [approval(1, 1, 1), approval(2, 1, 1), approval(3, 2, 1)] });
    expect(live.pinsByAgent.get(ids.agent(1))).toMatchObject({ count: 2 });
    expect(live.pinsByAgent.get(ids.agent(2))).toMatchObject({ count: 1, label: "Approval needed: desktop.mouse by Agent 2" });
    expect(live.pinsByResource.get(ids.res(1))).toMatchObject({ count: 3 });
    expect(live.pinsByAgent.size).toBe(2);
  });

  it("decided approvals draw no pin", () => {
    const live = deriveLive({ executions: [], details: new Map(), approvals: [approval(1, 1, 1, { status: "approved" })] });
    expect(live.pinsByAgent.size).toBe(0);
  });
});

describe("what an execution holds (the backend's activeResourceId is always null)", () => {
  const ev = (seq: number, type: "resource.acquired" | "resource.released", resourceId: string) => ({ seq, type, payload: { resourceId, exclusive: true } }) as never;
  it("acquired and not released, in event order", () => {
    expect(heldResources([ev(1, "resource.acquired", ids.res(1)), ev(2, "resource.acquired", ids.res(2)), ev(3, "resource.released", ids.res(1))])).toEqual([ids.res(2)]);
    expect(heldResources([ev(3, "resource.released", ids.res(1)), ev(1, "resource.acquired", ids.res(1))])).toEqual([]);
  });
  it("holding a resource marks it in use and the pair busy", () => {
    const e = exec(1, 1);
    const live = deriveLive({ executions: [e], details: new Map([[e.id, detail({ heldResourceIds: [ids.res(3)] })]]), approvals: [] });
    expect(live.inUse.has(ids.res(3))).toBe(true);
    expect(live.busyPairs.has(`${ids.agent(1)}:${ids.res(3)}`)).toBe(true);
  });
  it("a pending approval of a live execution puts its resource in use even before any event says so", () => {
    const e = exec(1, 1);
    const live = deriveLive({ executions: [e], details: new Map(), approvals: [approval(1, 1, 5, { executionId: e.id })] });
    expect(live.inUse.has(ids.res(5))).toBe(true);
  });
});

describe("pinActionable and which executions need a detail", () => {
  it("a pin is not actionable while stale, or when the request is no longer pending in the latest cache", () => {
    const pending = new Set(["a"]);
    expect(pinActionable("a", pending, false)).toBe(true);
    expect(pinActionable("a", pending, true)).toBe(false);
    expect(pinActionable("b", pending, false)).toBe(false);
  });
  it("only non-terminal executions are fetched again", () => {
    expect(idsNeedingDetail([exec(1, 1), exec(2, 1, { state: "failed" }), exec(3, 2, { state: "waiting_for_approval" })])).toHaveLength(2);
  });
  it("tasks are truncated for the block", () => {
    expect(truncateTask("x".repeat(100)).length).toBe(60);
    expect(truncateTask("short")).toBe("short");
  });
});

describe("useDebounced: a burst of summary changes makes ONE detail request (250 ms)", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it("only the last value of a burst is seen, after the quiet period", () => {
    const { result, rerender } = renderHook(({ v }) => useDebounced(v, 250), { initialProps: { v: 1 } });
    rerender({ v: 2 });
    rerender({ v: 3 });
    act(() => { vi.advanceTimersByTime(200); });
    expect(result.current).toBe(1);
    act(() => { vi.advanceTimersByTime(60); });
    expect(result.current).toBe(3);
  });
});
