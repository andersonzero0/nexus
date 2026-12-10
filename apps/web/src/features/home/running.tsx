import type { ConversationSummary, ExecutionSummary } from "@nexus/contracts";
import { BoxedList, BoxedRow } from "../../shared/ui/boxed-list";
import { AgentIcon } from "../../shared/ui/icons";

/** What the agents are doing now: chats that are replying and tasks that are running. Shows nothing while everything is quiet. */
export function Running({ chats, tasks }: { chats: ReadonlyArray<Pick<ConversationSummary, "id" | "title" | "agent">>; tasks: ReadonlyArray<Pick<ExecutionSummary, "id" | "task" | "agent">> }) {
  if (chats.length === 0 && tasks.length === 0) return null;
  return (
    <BoxedList label="Running">
      {chats.map((c) => <BoxedRow key={`c${c.id}`} to={`/c/${c.id}`} icon={<AgentIcon />} title={c.title} subtitle={c.agent.name} end={<span className="text-sm text-[var(--nx-ink-2)]">Replying</span>} />)}
      {tasks.map((t) => <BoxedRow key={`t${t.id}`} to={`/executions/${t.id}`} icon={<AgentIcon />} title={t.task} subtitle={t.agent.name} end={<span className="text-sm text-[var(--nx-ink-2)]">Running</span>} />)}
    </BoxedList>
  );
}
