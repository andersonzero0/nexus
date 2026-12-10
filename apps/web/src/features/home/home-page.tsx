import { Link, useNavigate } from "@tanstack/react-router";
import { AgentMascot } from "../../shared/personality/agent-mascot";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { useAgents } from "../agents/api";
import { useApprovals } from "../approvals/api";
import { useRecentConversations } from "../conversations/api";
import { useHistory } from "../history/api";
import { useProviders } from "../providers/api";
import { greeting } from "./greeting";
import { NeedsYou } from "./needs-you";
import { Running } from "./running";
import { StartComposer } from "./start-composer";

/** Home: say what you want, see what waits for you and what is running. One column, nothing else. */
export function HomePage() {
  const navigate = useNavigate();
  const agents = useAgents();
  const providers = useProviders();
  const recent = useRecentConversations(8);
  const approvals = useApprovals({ status: "pending" });
  const history = useHistory({ state: "running" }, true);

  if (agents.isPending || providers.isPending) return <div className="mx-auto max-w-[var(--nx-column-max)] p-6"><LoadingState label="Opening home…" skeleton /></div>;
  if (agents.isError) return <div className="mx-auto max-w-[var(--nx-column-max)] p-6"><ErrorState error={agents.error} title="Could not load your agents" onRetry={() => void agents.refetch()} /></div>;
  if (agents.data.length === 0) {
    return (
      <div className="mx-auto max-w-[var(--nx-column-max)] p-6">
        <EmptyState companion="home" title="Create your first agent" description="An agent does the work you ask for. Give it a name, a model and what it may use." action={<Link to="/agents" className="inline-flex items-center bg-[var(--nx-accent)] px-4 py-2 font-medium text-[var(--nx-accent-ink)]" style={{ borderRadius: "var(--nx-radius-pill)" }}>Create agent</Link>} />
      </div>
    );
  }

  const chats = recent.data?.items ?? [];
  const replying = chats.filter((c) => c.status === "replying");
  const tasks = (history.data?.pages.flatMap((p) => p.items) ?? []).flatMap((i) => (i.kind === "execution" && i.execution.state === "running" ? [i.execution] : []));
  const waiting = approvals.data ?? [];
  const working = replying.length + tasks.length;
  const hello = greeting({ hour: new Date().getHours(), working, waiting: waiting.length });
  const preferred = chats.find((c) => !c.agent.deleted)?.agent.id;
  const first = agents.data.find((a) => a.enabled && a.status === "enabled") ?? agents.data[0];
  const modelConnected = (providers.data ?? []).some((p) => p.status !== "invalid");

  return (
    <div className="mx-auto flex w-full max-w-[var(--nx-column-max)] flex-col gap-6 px-4 pb-8 pt-8 md:pt-[12vh]">
      <div className="flex items-center gap-3">
        {first ? <AgentMascot agentId={first.id} state={waiting.length > 0 ? "needs_you" : working > 0 ? "working" : "idle"} /> : null}
        <div>
          <h1 className="text-2xl">{hello.title}</h1>
          <p className="text-[var(--nx-ink-2)]">{hello.line}</p>
        </div>
      </div>
      <StartComposer
        agents={agents.data}
        preferredAgentId={preferred}
        modelConnected={modelConnected}
        onStarted={(id, machine) => { void navigate({ to: "/c/$conversationId", params: { conversationId: id }, search: machine ? { machine } : {} }); }}
      />
      <NeedsYou approvals={waiting} />
      <Running chats={replying} tasks={tasks} />
    </div>
  );
}
