import type { ExecutionDetail, ExecutionEvent } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { applyEventToDetail, mergeEvents } from "../src/features/executions/live-cache";

const ID = "00000000-0000-4000-8000-000000000001";
const ev = (seq: number, type: string, payload: Record<string, unknown>): ExecutionEvent =>
  ({ id: ID, executionId: ID, seq, at: "2026-01-01T00:00:00.000Z", actor: "runtime", type, payload }) as unknown as ExecutionEvent;
const detail = (over: Partial<ExecutionDetail> = {}): ExecutionDetail =>
  ({ state: "queued", activity: "idle", stateReason: null, startedAt: null, endedAt: null, stepCount: 0, lastSeq: 0, result: null, error: null, ...over }) as unknown as ExecutionDetail;

describe("live cache", () => {
  it("merges by seq: de-duplicates replays and orders the timeline", () => {
    const merged = mergeEvents([ev(1, "step.started", { index: 0 }), ev(3, "agent.message", { text: "c" })], [ev(2, "agent.message", { text: "b" }), ev(3, "agent.message", { text: "c" })]);
    expect(merged.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it("folds state, activity, steps and result into the detail", () => {
    let d = detail();
    d = applyEventToDetail(d, ev(1, "execution.state_changed", { from: "queued", to: "running", activity: "thinking" }));
    d = applyEventToDetail(d, ev(2, "step.started", { index: 1 }));
    d = applyEventToDetail(d, ev(3, "execution.result", { result: "done" }));
    d = applyEventToDetail(d, ev(4, "execution.state_changed", { from: "running", to: "completed", activity: "finished" }));
    expect(d).toMatchObject({ state: "completed", activity: "finished", stepCount: 2, result: "done", lastSeq: 4 });
    expect(d.startedAt).not.toBeNull();
    expect(d.endedAt).not.toBeNull();
  });

  it("ignores events at or before lastSeq", () => {
    const d = detail({ lastSeq: 5, state: "running" });
    expect(applyEventToDetail(d, ev(5, "execution.state_changed", { from: "running", to: "failed", activity: "finished" }))).toBe(d);
  });
});
