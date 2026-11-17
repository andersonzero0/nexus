import type { ExecutionEvent, VisualCapture } from "@nexus/contracts";

/** What the user picked, from either side: a timeline entry or a capture (FR-047). All fields are derived from one pick. */
export interface Selection {
  readonly toolInvocationId: string | null;
  readonly captureId: string | null;
  /** The timeline entry to scroll to / highlight as the primary one. */
  readonly seq: number | null;
}

export const NO_SELECTION: Selection = { toolInvocationId: null, captureId: null, seq: null };

/** Event types a user can select: the entries that belong to a tool invocation. */
export const isSelectableEvent = (e: ExecutionEvent): boolean => e.type.startsWith("tool.") && e.toolInvocationId !== undefined;

const byCapturedAtDesc = (a: VisualCapture, b: VisualCapture): number => (a.capturedAt < b.capturedAt ? 1 : a.capturedAt > b.capturedAt ? -1 : 0);

/** The capture shown for a tool invocation: the newest one taken for it (the state the action left behind). */
export function captureForInvocation(toolInvocationId: string | null, captures: readonly VisualCapture[]): VisualCapture | undefined {
  if (!toolInvocationId) return undefined;
  return captures.filter((c) => c.toolInvocationId === toolInvocationId).sort(byCapturedAtDesc)[0];
}

/** Picking a timeline entry selects its invocation and, when one exists, the capture taken for it. */
export function selectEvent(event: ExecutionEvent, captures: readonly VisualCapture[]): Selection {
  const toolInvocationId = event.toolInvocationId ?? null;
  return { toolInvocationId, captureId: captureForInvocation(toolInvocationId, captures)?.id ?? null, seq: event.seq };
}

/** The entry that best represents a capture: its invocation's outcome, else the request, else the event at its seq. */
export function eventForCapture(capture: VisualCapture, events: readonly ExecutionEvent[]): ExecutionEvent | undefined {
  if (capture.toolInvocationId) {
    const of = events.filter((e) => e.toolInvocationId === capture.toolInvocationId && e.type.startsWith("tool."));
    const outcome = of.find((e) => e.type === "tool.succeeded" || e.type === "tool.failed");
    const found = outcome ?? of.find((e) => e.type === "tool.requested") ?? of[0];
    if (found) return found;
  }
  if (capture.eventSeq !== null) return events.find((e) => e.seq === capture.eventSeq);
  return undefined;
}

/** Picking a capture highlights its entry; a capture with no matching entry (manual, fallback) selects only itself. */
export function selectCapture(capture: VisualCapture, events: readonly ExecutionEvent[]): Selection {
  const event = eventForCapture(capture, events);
  return { toolInvocationId: event?.toolInvocationId ?? capture.toolInvocationId, captureId: capture.id, seq: event?.seq ?? null };
}

/** Every entry of the selected invocation is highlighted together (request, authorization, execution, outcome). */
export const isHighlighted = (event: ExecutionEvent, selection: Selection): boolean =>
  (selection.toolInvocationId !== null && event.toolInvocationId === selection.toolInvocationId && event.type.startsWith("tool.")) || (selection.seq !== null && event.seq === selection.seq);
