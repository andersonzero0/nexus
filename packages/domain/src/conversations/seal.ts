import type { ToolInvocationStatus, TranscriptEntry } from "@nexus/contracts";

/** What the platform knows about one tool call of the turn (its invocation row). */
export interface SealInvocation {
  readonly toolCallId: string;
  readonly status: ToolInvocationStatus;
}

export const SEAL_OUTCOME_UNKNOWN = "OUTCOME_UNKNOWN: the platform stopped while this ran; it was not run again";

/** Synthetic tool-result text derived from an invocation's final status (FR-029). */
export function syntheticResultText(status: ToolInvocationStatus | undefined): string {
  switch (status) {
    case "cancelled":
      return "CANCELLED";
    case "outcome_unknown":
    case "executing":
    case "succeeded":
    case "failed":
      return SEAL_OUTCOME_UNKNOWN;
    case "denied":
      return "DENIED: the call was not allowed";
    case "rejected":
      return "DENIED: the approval was rejected";
    default:
      return "NOT_RUN: the turn ended before this call ran";
  }
}

/**
 * Seals a turn transcript: when the last entry is an assistant entry whose tool calls were never answered, returns the
 * synthetic `tool` entry (one result per call) to append; `null` when there is nothing to seal. The runtime appends one `tool`
 * entry per step, so a transcript ends either with answered calls or with a bare assistant entry.
 */
export function sealTranscript(lastEntry: TranscriptEntry | undefined, invocations: readonly SealInvocation[]): TranscriptEntry | null {
  if (lastEntry?.role !== "assistant") return null;
  const calls = lastEntry.content.filter((b): b is Extract<typeof b, { type: "tool_call" }> => b.type === "tool_call");
  if (calls.length === 0) return null;
  const byCall = new Map(invocations.map((i) => [i.toolCallId, i.status] as const));
  return {
    role: "tool",
    content: calls.map((call) => ({
      type: "tool_result" as const,
      toolCallId: call.id,
      content: [{ type: "text" as const, text: syntheticResultText(byCall.get(call.id)) }],
      isError: true,
    })),
  };
}
