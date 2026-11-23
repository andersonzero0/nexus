import type { ChatEntry } from "./project";

const LIVE_TOOL = new Set(["requested", "running"]);

/**
 * What the chat says while the agent is busy, so the owner never stares at a silent screen. `null` when nothing is happening.
 * Derived from what the log already shows: the last thing in it tells what the agent is doing now.
 */
export function workingLabel(status: "idle" | "replying" | "waiting_for_approval" | "closed", entries: readonly ChatEntry[]): string | null {
  if (status === "waiting_for_approval") return "Waiting for your approval";
  if (status !== "replying") return null;
  const last = entries[entries.length - 1];
  if (last?.kind === "tool") return LIVE_TOOL.has(last.status) ? `Running ${last.toolKey}…` : last.status === "waiting_for_approval" ? "Waiting for your approval" : "Thinking about the result…";
  return "Thinking…";
}
