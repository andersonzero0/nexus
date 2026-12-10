import { Link } from "@tanstack/react-router";
import type { ConversationSummary } from "@nexus/contracts";
import { HeaderBar } from "../../shared/ui/header-bar";
import { BackIcon } from "../../shared/ui/icons";
import { AgentMascot, type AgentMascotState } from "../../shared/personality/agent-mascot";
import { StatusMark } from "../../shared/ui/status-mark";

const STATUS_TEXT = { idle: "Ready", replying: "Replying", waiting_for_approval: "Waiting for your approval", closed: "Closed" } as const;

/** What the mascot shows: working while the agent replies, needs-you while an approval waits, asleep when nothing more can happen here. */
export function chatState(summary: Pick<ConversationSummary, "status" | "agent">): AgentMascotState {
  if (summary.agent.deleted || summary.status === "closed") return "asleep";
  if (summary.status === "waiting_for_approval") return "needs_you";
  if (summary.status === "replying") return "working";
  return "idle";
}

/** The chat's header bar: back (small screens), the agent's face, name and model, the title, and where the chat stands. */
export function ChatHeader({ summary, modelId }: { summary: ConversationSummary; modelId: string | undefined }) {
  return (
    <div role="group" aria-label="Chat header" className="shrink-0 border-b border-[var(--nx-line)]">
      <HeaderBar
        start={
          <>
            <Link to="/" aria-label="Back to Home" className="inline-flex min-h-10 min-w-10 items-center justify-center text-[var(--nx-ink-2)] hover:bg-[var(--nx-row-hover)] md:hidden" style={{ borderRadius: "var(--nx-radius-md)" }}>
              <BackIcon />
            </Link>
            <span className="flex min-w-0 items-center gap-2">
              <AgentMascot agentId={summary.agent.id} state={chatState(summary)} />
              <span className="flex min-w-0 flex-col text-left leading-tight">
                <span className="truncate text-sm">{summary.agent.name}</span>
                {modelId ? <span className="truncate font-mono text-xs text-[var(--nx-ink-2)]">{modelId}</span> : null}
              </span>
            </span>
          </>
        }
        title={<h1 className="truncate text-base" title={summary.title}>{summary.title}</h1>}
        end={
          <span className="flex items-center gap-1 text-sm text-[var(--nx-ink-2)]" data-testid="conversation-status">
            {summary.agent.deleted ? "Agent deleted" : STATUS_TEXT[summary.status]}
            {summary.status === "replying" || summary.status === "waiting_for_approval" ? <StatusMark domain="execution" value={summary.status === "replying" ? "running" : "waiting_for_approval"} /> : null}
          </span>
        }
      />
    </div>
  );
}
