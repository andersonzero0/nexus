import type { ConversationEvent, ExecutionEvent, ExecutionState, Note, TurnKind } from "@nexus/contracts";

/** Spec 003: the pure projection of turns + events into the entries of the chat (research R3, FR-005, FR-013, FR-029). */

export type ToolEntryStatus = "requested" | "running" | "succeeded" | "failed" | "denied" | "waiting_for_approval" | "held" | "outcome_unknown" | "cancelled";

export const TOOL_STATUS_LABEL: Record<ToolEntryStatus, string> = {
  requested: "requested",
  running: "running",
  succeeded: "succeeded",
  failed: "failed",
  denied: "denied",
  waiting_for_approval: "waiting for approval",
  held: "held",
  outcome_unknown: "outcome unknown",
  cancelled: "cancelled",
};

export type ApprovalEntryStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled";

export type ChatEntry =
  | { readonly kind: "user"; readonly key: string; readonly turnId: string; readonly messageId: string; readonly ordinal: number; readonly text: string; readonly at: string; readonly stepIndex: number | null }
  | { readonly kind: "agent"; readonly key: string; readonly turnId: string; readonly text: string; readonly at: string }
  | {
      readonly kind: "tool";
      readonly key: string;
      readonly turnId: string;
      readonly invocationId: string;
      readonly toolKey: string;
      readonly status: ToolEntryStatus;
      readonly paramsMasked: unknown;
      readonly resultSummary: string | null;
      readonly error: { readonly code: string; readonly message: string } | null;
      readonly denyReason: string | null;
      readonly resourceId: string | null;
      readonly captureIds: readonly string[];
      readonly at: string;
      readonly endedAt: string | null;
      readonly durationMs: number | null;
    }
  | {
      readonly kind: "approval";
      readonly key: string;
      readonly turnId: string;
      readonly approvalRequestId: string;
      readonly operation: string;
      readonly paramsMasked: unknown;
      readonly resourceId: string | null;
      readonly status: ApprovalEntryStatus;
      readonly at: string;
    }
  | { readonly kind: "note"; readonly key: string; readonly note: Note; readonly at: string }
  /** Spec 004 (FR-048): the platform's one reminder after a failed or denied last action. Not something the agent said. */
  | { readonly kind: "platform_note"; readonly key: string; readonly turnId: string; readonly noteKind: "failure" | "denial"; readonly code: string; readonly text: string; readonly at: string }
  | { readonly kind: "turn_end"; readonly key: string; readonly turnId: string; readonly state: "failed" | "cancelled" | "interrupted"; readonly code: string | null; readonly reason: string; readonly at: string }
  | { readonly kind: "not_delivered"; readonly key: string; readonly text: string; readonly at: string }
  /** A reply the provider refused as too long before any output: nothing was sent, the text went back to the input (FR-028). */
  | { readonly kind: "rejected"; readonly key: string; readonly turnId: string; readonly at: string };

export interface TurnView {
  readonly id: string;
  readonly number: number;
  readonly kind: TurnKind;
  readonly state: ExecutionState;
  readonly events: readonly ExecutionEvent[];
  /** The turn the provider rejected as too long: it is not part of the conversation. */
  readonly excluded?: boolean;
}

const TERMINAL: readonly ExecutionState[] = ["completed", "failed", "cancelled", "interrupted"];
export const isTerminalState = (s: ExecutionState): boolean => TERMINAL.includes(s);

/** Merge by `seq`: replays, backfill and the REST copy of a turn never produce duplicates; the result is ordered. */
export function mergeBySeq<T extends { readonly seq: number }>(...lists: ReadonlyArray<readonly T[]>): T[] {
  const bySeq = new Map<number, T>();
  for (const list of lists) for (const e of list) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

const summaryText = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type MutableTool = Mutable<Extract<ChatEntry, { kind: "tool" }>>;
type MutableApproval = Mutable<Extract<ChatEntry, { kind: "approval" }>>;

function turnEntries(turn: TurnView): ChatEntry[] {
  if (turn.excluded === true && isTerminalState(turn.state)) return [{ kind: "rejected", key: `${turn.id}:rejected`, turnId: turn.id, at: turn.events[turn.events.length - 1]?.at ?? "" }];
  const out: ChatEntry[] = [];
  const tools = new Map<string, MutableTool>();
  const approvals = new Map<string, MutableApproval>();
  const toolOfApproval = new Map<string, string>();
  let endReason: { code: string | null; reason: string; at: string } | null = null;
  for (const e of mergeBySeq(turn.events)) {
    const key = `${turn.id}:${String(e.seq)}`;
    switch (e.type) {
      case "conversation.message_delivered":
        out.push({ kind: "user", key, turnId: turn.id, messageId: e.payload.messageId, ordinal: e.payload.ordinal, text: e.payload.text, at: e.at, stepIndex: e.payload.stepIndex });
        break;
      case "agent.message":
        out.push({ kind: "agent", key, turnId: turn.id, text: e.payload.text, at: e.at });
        break;
      case "platform.reminder":
        out.push({ kind: "platform_note", key, turnId: turn.id, noteKind: e.payload.kind, code: e.payload.code, text: e.payload.text, at: e.at });
        break;
      case "tool.requested": {
        const id = e.toolInvocationId ?? key;
        const entry: MutableTool = {
          kind: "tool", key: `tool:${id}`, turnId: turn.id, invocationId: id, toolKey: e.payload.toolKey, status: "requested", paramsMasked: e.payload.paramsMasked,
          resultSummary: null, error: null, denyReason: null, resourceId: e.payload.resourceId ?? null, captureIds: [], at: e.at, endedAt: null, durationMs: null,
        };
        tools.set(id, entry);
        out.push(entry);
        break;
      }
      case "tool.authorized":
      case "tool.executing": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t && t.status !== "succeeded" && t.status !== "failed") t.status = e.type === "tool.executing" ? "running" : t.status;
        break;
      }
      case "tool.held": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t) t.status = "held";
        break;
      }
      case "tool.succeeded": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t) { t.status = "succeeded"; t.resultSummary = e.payload.resultSummary; t.durationMs = e.payload.durationMs; t.endedAt = e.at; }
        break;
      }
      case "tool.failed": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t) { t.status = "failed"; t.error = e.payload.error; t.durationMs = e.payload.durationMs; t.endedAt = e.at; }
        break;
      }
      case "tool.denied": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t) { t.status = "denied"; t.denyReason = e.payload.reason; t.endedAt = e.at; }
        break;
      }
      case "tool.outcome_unknown": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t) { t.status = "outcome_unknown"; t.endedAt = e.at; }
        break;
      }
      case "visual.captured": {
        const t = e.payload.toolInvocationId ? tools.get(e.payload.toolInvocationId) : undefined;
        if (t) t.captureIds = [...t.captureIds, e.payload.visualCaptureId];
        break;
      }
      case "approval.requested": {
        const t = e.toolInvocationId ? tools.get(e.toolInvocationId) : undefined;
        if (t) t.status = "waiting_for_approval";
        const entry: MutableApproval = {
          kind: "approval", key: `approval:${e.payload.approvalRequestId}`, turnId: turn.id, approvalRequestId: e.payload.approvalRequestId, operation: e.payload.operation,
          paramsMasked: e.payload.paramsMasked, resourceId: e.payload.resourceId ?? null, status: "pending", at: e.at,
        };
        approvals.set(e.payload.approvalRequestId, entry);
        if (e.toolInvocationId) toolOfApproval.set(e.payload.approvalRequestId, e.toolInvocationId);
        out.push(entry);
        break;
      }
      case "approval.decided": {
        const a = approvals.get(e.payload.approvalRequestId);
        if (a) a.status = e.payload.decision;
        const t = tools.get(toolOfApproval.get(e.payload.approvalRequestId) ?? "");
        // approved → the call goes on (running); anything else is decided by the events that follow (denied / cancelled)
        if (t?.status === "waiting_for_approval" && e.payload.decision === "approved") t.status = "running";
        break;
      }
      case "limit.reached":
        endReason = { code: "LIMIT_REACHED", reason: `The agent reached its ${e.payload.limit.replaceAll("_", " ")} limit`, at: e.at };
        break;
      case "execution.error": {
        if (e.payload.code === "LIMIT_REACHED") {
          // `limit.reached` already named it; without that event the code and message still say which limit
          const named = /Limit reached: ([a-z_]+)/.exec(e.payload.message)?.[1];
          if (!endReason) endReason = { code: "LIMIT_REACHED", reason: named ? `The agent reached its ${named.replaceAll("_", " ")} limit` : "The agent reached one of its limits", at: e.at };
          break;
        }
        endReason = { code: e.payload.code, reason: e.payload.message, at: e.at };
        break;
      }
      case "execution.state_changed":
        if (!endReason && (e.payload.to === "cancelled" || e.payload.to === "interrupted") && e.payload.reason) endReason = { code: null, reason: e.payload.reason, at: e.at };
        break;
      default:
        break;
    }
  }
  if (isTerminalState(turn.state)) {
    // a call still open when its turn ended can no longer change: say what we know (FR-029)
    for (const t of tools.values()) {
      if (t.status === "running") t.status = "outcome_unknown";
      else if (t.status === "requested" || t.status === "held" || t.status === "waiting_for_approval") t.status = "cancelled";
    }
    for (const a of approvals.values()) if (a.status === "pending") a.status = "cancelled";
    if (turn.state === "failed" || turn.state === "cancelled" || turn.state === "interrupted") {
      const fallback = turn.state === "cancelled" ? "Stopped before it finished" : turn.state === "interrupted" ? "Interrupted by a restart or crash" : "The reply failed";
      out.push({ kind: "turn_end", key: `${turn.id}:end`, turnId: turn.id, state: turn.state, code: endReason?.code ?? null, reason: endReason?.reason ?? fallback, at: endReason?.at ?? out[out.length - 1]?.at ?? "" });
    }
  }
  return out;
}

/** Everything the chat shows, in order. Handoff turns write a note and never appear in the chat. */
export function projectChat(input: { readonly turns: readonly TurnView[]; readonly events: readonly ConversationEvent[] }): ChatEntry[] {
  const events = mergeBySeq(input.events);
  const before = new Map<string, ChatEntry[]>();
  const after = new Map<string, ChatEntry[]>();
  const atStart: ChatEntry[] = [];
  const atEnd: ChatEntry[] = [];
  const texts = new Map<string, string>();
  let lastTurn: string | null = null;
  const push = (map: Map<string, ChatEntry[]>, id: string, entry: ChatEntry): void => {
    map.set(id, [...(map.get(id) ?? []), entry]);
  };
  for (const e of events) {
    switch (e.type) {
      case "message.accepted":
        texts.set(e.payload.messageId, e.payload.text);
        break;
      case "turn.started":
        lastTurn = e.payload.turnId;
        break;
      case "note.added": {
        const entry: ChatEntry = { kind: "note", key: `note:${String(e.seq)}`, note: e.payload, at: e.at };
        if (e.payload.kind === "agent_changed" && e.turnId) push(before, e.turnId, entry);
        else if (e.payload.kind === "handoff_from") atStart.push(entry);
        else if (lastTurn) push(after, lastTurn, entry);
        else atStart.push(entry);
        break;
      }
      case "messages.discarded":
        if (e.payload.reason === "agent_deleted") {
          for (const id of e.payload.messageIds) atEnd.push({ kind: "not_delivered", key: `nd:${id}`, text: texts.get(id) ?? "", at: e.at });
        }
        break;
      default:
        break;
    }
  }
  const out: ChatEntry[] = [...atStart];
  for (const turn of [...input.turns].sort((a, b) => a.number - b.number)) {
    if (turn.kind === "handoff") continue;
    out.push(...(before.get(turn.id) ?? []), ...turnEntries(turn), ...(after.get(turn.id) ?? []));
  }
  out.push(...atEnd);
  return out;
}

/** The one-line description of a tool call's arguments for the collapsed entry. */
export const describeParams = (p: unknown): string => {
  if (p === null || p === undefined) return "";
  const s = summaryText(p);
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
};
