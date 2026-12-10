import { Button } from "@heroui/react";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorState } from "../../../shared/ui/states";
import { StatusMark } from "../../../shared/ui/status-mark";
import { DisableDialog, EditDialog } from "../../agents/dialogs";
import { useAgent, useAgentAccess, useEnableAgent } from "../../agents/api";
import { MemoryPanel } from "../../agents/memory/memory-panel";
import { PromptTab } from "../../prompt/prompt-tab";
import { QualityTab } from "../../quality/quality-tab";
import { ConversationList } from "../../conversations/conversation-list";
import { ConversationView } from "../../conversations/conversation-view";
import { ConversationWithScreen } from "./conversation-with-screen";
import { RunTaskDialog } from "../../executions/run-task-dialog";
import { useWorkspaceActions } from "../actions";
import type { AgentBlock, EnvironmentBlock } from "../model/types";
import { AgentTasks } from "./agent-tasks";
import { Tabs } from "./tabs";
import type { AgentSummary } from "@nexus/contracts";

/**
 * The agent card: facts, edit, enable / disable, delete, memory, "Give a task" and the conversations of this agent (spec 003).
 * The open conversation lives in the URL (`?open=agent:<id>&conversation=<id>`), so a link from an approval lands in the chat.
 */
export function AgentCard({ block, summary, onWiden, onWidenScreen, machines = [], panelWidth = 480, maximized = false, onMaximize }: { block: AgentBlock; summary: AgentSummary | undefined; onWiden?: (() => void) | undefined; onWidenScreen?: (() => void) | undefined; machines?: readonly EnvironmentBlock[]; panelWidth?: number; maximized?: boolean; onMaximize?: ((on: boolean) => void) | undefined }) {
  const agent = useAgent(block.id);
  const access = useAgentAccess(block.id);
  const enable = useEnableAgent();
  const { requestDelete } = useWorkspaceActions();
  const navigate = useNavigate();
  const { conversation: conversationId } = useSearch({ from: "/map" });
  const [tab, setTab] = useState(conversationId ? "conversation" : "details");
  const [editing, setEditing] = useState(false);
  const [running, setRunning] = useState(false);
  const [disabling, setDisabling] = useState(false);
  const [started, setStarted] = useState<string | null>(null);
  const openConversation = (id: string | undefined): void => {
    void navigate({ to: "/map", search: id ? { open: `agent:${block.id}`, conversation: id } : { open: `agent:${block.id}` } });
    setTab(id ? "conversation" : "details");
    if (id) onWiden?.();
  };
  const persistent = agent.data?.memoryMode === "persistent";

  const details = (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <StatusMark domain="agent" value={block.status} />
      </div>
      {block.statusReasons.length > 0 ? <p className="text-sm text-[var(--nx-status-attention-ink)]">{block.statusReasons.join("; ")}</p> : null}
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm" aria-label="Agent details">
        <dt className="text-[var(--nx-ink-2)]">Model</dt>
        <dd>{block.model ?? "not chosen"}{block.providerLabel ? ` · ${block.providerLabel}` : ""}</dd>
        <dt className="text-[var(--nx-ink-2)]">Effort</dt>
        <dd>{block.effort ?? "default"}</dd>
        <dt className="text-[var(--nx-ink-2)]">Memory</dt>
        <dd>{agent.data ? (persistent ? "remembers between tasks" : "none") : "…"}</dd>
      </dl>
      <section aria-label="Access" className="flex flex-col gap-1">
        <h3 className="text-sm font-medium">Can use</h3>
        {access.isError ? <ErrorState error={access.error} onRetry={() => void access.refetch()} /> : null}
        {access.data ? (
          access.data.resources.length === 0 ? (
            <p className="text-sm text-[var(--nx-ink-2)]">Nothing yet. Draw a line from this agent to a machine or resource.</p>
          ) : (
            <ul className="text-sm" aria-label="Resources this agent can use">
              {access.data.resources.map((r) => (
                <li key={r.grant.id}>{r.resource.name} <span className="text-[var(--nx-ink-2)]">({r.resource.type})</span></li>
              ))}
            </ul>
          )
        ) : null}
        {access.data?.warnings.map((w) => <p key={w} className="text-sm text-[var(--nx-status-attention-ink)]">{w}</p>)}
      </section>
      {started ? (
        <p role="status" className="text-sm" data-testid="task-started">
          Task started — it is followed below and on the canvas. <Link to="/executions/$executionId" params={{ executionId: started }} className="underline">Open the live monitor</Link>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" isDisabled={block.status !== "enabled"} onPress={() => { setStarted(null); setRunning(true); }}>Give a task</Button>
        <Button size="sm" variant="secondary" onPress={() => { setEditing(true); }}>Edit</Button>
        {summary?.enabled === false || block.status === "disabled" ? (
          <Button size="sm" variant="secondary" isDisabled={enable.isPending} onPress={() => { enable.mutate(block.id); }}>Enable</Button>
        ) : (
          <Button size="sm" variant="secondary" onPress={() => { setDisabling(true); }}>Disable</Button>
        )}
        <Button size="sm" variant="danger-soft" onPress={() => { requestDelete(block); }}>Delete…</Button>
      </div>
      {enable.isError ? <ErrorState error={enable.error} title="Could not enable the agent" /> : null}
      <AgentTasks agentId={block.id} />
      <section aria-label="Conversation" className="nx-card p-3" data-testid="agent-conversation">
        <ConversationList
          agentId={block.id}
          canStart={block.status === "enabled"}
          startBlockedReason={block.status === "enabled" ? null : "Enable this agent to talk with it."}
          onOpen={(id) => { openConversation(id); }}
        />
      </section>
    </>
  );

  return (
    <>
      <h2 className="text-[length:var(--nx-text-xl)]">{block.name}</h2>
      <Tabs
        label={`${block.name} sections`}
        active={tab}
        onChange={setTab}
        tabs={[
          { id: "details", label: "Details", content: details },
          ...(conversationId ? [{ id: "conversation", label: "Conversation", content: <ConversationWithScreen machines={machines} panelWidth={panelWidth} maximized={maximized} onMaximize={(on) => { onMaximize?.(on); }} onWiden={() => { onWidenScreen?.(); }}><ConversationView fill conversationId={conversationId} onClose={() => { onMaximize?.(false); openConversation(undefined); }} onOpenConversation={(id) => { openConversation(id); }} /></ConversationWithScreen> }] : []),
          { id: "prompt", label: "Prompt", content: <PromptTab agentId={block.id} /> },
          { id: "quality", label: "Quality", content: <QualityTab agentId={block.id} /> },
          ...(persistent ? [{ id: "memory", label: "Memory", content: <MemoryPanel agentId={block.id} /> }] : []),
        ]}
      />
      <EditDialog agentId={editing ? block.id : null} creating={false} onClose={() => { setEditing(false); }} />
      <RunTaskDialog
        agent={running ? ({ id: block.id, name: block.name } as AgentSummary) : null}
        onClose={() => { setRunning(false); }}
        onSubmitted={(id) => { setRunning(false); setStarted(id); }}
      />
      <DisableDialog agent={disabling ? ({ id: block.id, name: block.name } as AgentSummary) : null} onClose={() => { setDisabling(false); }} />
    </>
  );
}
