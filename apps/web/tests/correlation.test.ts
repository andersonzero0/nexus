import type { ExecutionEvent, VisualCapture } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import { NO_SELECTION, captureForInvocation, eventForCapture, isHighlighted, isSelectableEvent, selectCapture, selectEvent } from "../src/features/monitor/correlation";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const INV1 = U(11);
const INV2 = U(12);
const ev = (seq: number, type: string, toolInvocationId?: string): ExecutionEvent =>
  ({ id: U(900 + seq), executionId: U(999), seq, at: "2026-01-01T00:00:00.000Z", actor: "gateway", type, payload: {}, ...(toolInvocationId ? { toolInvocationId } : {}) }) as unknown as ExecutionEvent;
const cap = (n: number, toolInvocationId: string | null, capturedAt: string, eventSeq: number | null = null, phase = "after_action"): VisualCapture =>
  ({ id: U(n), executionId: U(999), resourceId: U(5), toolInvocationId, eventSeq, phase, capturedAt, width: 1280, height: 720 }) as VisualCapture;

const events = [ev(1, "tool.requested", INV1), ev(2, "tool.authorized", INV1), ev(3, "tool.executing", INV1), ev(4, "tool.succeeded", INV1), ev(5, "agent.message"), ev(6, "tool.requested", INV2), ev(7, "tool.failed", INV2)];
const captures = [cap(21, INV1, "2026-01-01T00:00:01.000Z"), cap(22, INV1, "2026-01-01T00:00:02.000Z"), cap(23, INV2, "2026-01-01T00:00:03.000Z")];

describe("timeline → capture", () => {
  it("selecting any entry of an invocation picks the newest capture taken for it", () => {
    expect(selectEvent(events[0] as ExecutionEvent, captures)).toEqual({ toolInvocationId: INV1, captureId: U(22), seq: 1 });
    expect(captureForInvocation(INV1, captures)?.id).toBe(U(22));
  });
  it("selects the entry alone when no capture exists for it", () => {
    expect(selectEvent(events[0] as ExecutionEvent, [])).toEqual({ toolInvocationId: INV1, captureId: null, seq: 1 });
  });
  it("only tool entries that belong to an invocation are selectable", () => {
    expect(events.filter(isSelectableEvent).map((e) => e.seq)).toEqual([1, 2, 3, 4, 6, 7]);
  });
});

describe("capture → timeline", () => {
  it("highlights the invocation outcome, falling back to the request", () => {
    expect(eventForCapture(captures[0] as VisualCapture, events)?.seq).toBe(4);
    expect(eventForCapture(captures[2] as VisualCapture, events)?.seq).toBe(7);
    expect(eventForCapture(captures[0] as VisualCapture, events.filter((e) => e.type === "tool.requested"))?.seq).toBe(1);
  });
  it("falls back to the capture's event seq, then to selecting only the capture", () => {
    expect(selectCapture(cap(30, null, "2026-01-01T00:00:04.000Z", 5), events)).toEqual({ toolInvocationId: null, captureId: U(30), seq: 5 });
    expect(selectCapture(cap(31, null, "2026-01-01T00:00:05.000Z", null, "manual"), events)).toEqual({ toolInvocationId: null, captureId: U(31), seq: null });
  });
});

describe("highlighting", () => {
  it("lights every tool entry of the selected invocation and nothing else", () => {
    const sel = selectCapture(captures[0] as VisualCapture, events);
    expect(events.filter((e) => isHighlighted(e, sel)).map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(events.some((e) => isHighlighted(e, NO_SELECTION))).toBe(false);
  });
});
