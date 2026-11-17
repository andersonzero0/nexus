import type { TranscriptEntry } from "@nexus/contracts";

export interface PendingToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: unknown;
}

export type SuspendReason = "approval_pending" | "paused" | "held";

/**
 * Resume support for `continue` jobs (T191). When a run suspends on `pending_approval`/`held`, the transcript still ends
 * with the assistant turn whose tool calls have no results (the results are never half-appended). The gateway holds the
 * truth for each call under its idempotency key, so the next runner just asks again: it gets the stored result of a
 * call that ran, the decision of an approved/rejected one, or `pending_approval`/`held` if it is still unresolved.
 */
export function unansweredToolCalls(transcript: readonly TranscriptEntry[]): PendingToolCall[] {
  const last = transcript[transcript.length - 1];
  if (last?.role !== "assistant") return [];
  return last.content.flatMap((block) => (block.type === "tool_call" ? [{ id: block.id, name: block.name, input: block.input }] : []));
}

/** Which of the gateway's answers stops the run (and why); `undefined` = every call is resolved. */
export function suspensionOf(statuses: readonly string[]): SuspendReason | undefined {
  if (statuses.includes("pending_approval")) return "approval_pending";
  if (statuses.includes("held")) return "held";
  return undefined;
}
