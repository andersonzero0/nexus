import { Button } from "@heroui/react";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { NoteEntry, type NoteActions } from "./note-entry";
import type { ChatEntry } from "./model/project";
import { ToolEntry } from "./tool-entry";
import { RunPromptDisclosure } from "../prompt/run-prompt-panel";
import { LabelMenu } from "../quality/label-menu";
import { TeachDialog } from "../teach/teach-dialog";
import { nextOwnerMessage } from "../teach/model/teach-draft";

export interface MessageListProps {
  readonly entries: readonly ChatEntry[];
  readonly hasOlder: boolean;
  readonly loadingOlder: boolean;
  readonly onLoadOlder: () => void;
  /** Actions of the LAST `continue_blocked` note (the only one that can still be acted on). */
  readonly noteActions?: NoteActions;
  /** Renders the inline approval card of an approval request (the chat decides nothing itself, FR-017). */
  readonly renderApproval?: (entry: Extract<ChatEntry, { kind: "approval" }>) => ReactNode;
  /** Take all the height the parent gives and scroll inside it (the agent panel); otherwise capped at 28rem. */
  readonly fill?: boolean;
  /** What the agent is doing right now (from `workingLabel`); shown as a live line at the end of the log. */
  readonly working?: string | null;
  /** Spec 004: lets the owner teach the agent from a reply. Absent = no "Teach this" action (a deleted agent, or no persistent memory). */
  readonly teach?: { readonly agentId: string; readonly conversationId: string };
}

const time = (iso: string): string => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");

/** The conversation log: owner messages, the agent's replies, tools it used (collapsed), approvals, notes. Older turns load on demand. */
export function MessageList({ entries, hasOlder, loadingOlder, onLoadOlder, noteActions, renderApproval, fill = false, working = null, teach }: MessageListProps) {
  const [teaching, setTeaching] = useState<{ turnId: string; next: string | null } | null>(null);
  const end = useRef<HTMLLIElement>(null);
  const lastKey = entries[entries.length - 1]?.key;
  useEffect(() => {
    // follow the conversation as it grows, without fighting a reader who scrolled up
    // jsdom (unit tests) has no scrollIntoView
    if (typeof end.current?.scrollIntoView === "function") end.current.scrollIntoView({ block: "end" });
  }, [lastKey, entries.length, working]);
  const lastBlocked = [...entries].reverse().find((e) => e.kind === "note" && e.note.kind === "continue_blocked");
  return (
    <div role="log" aria-label="Conversation" aria-relevant="additions" tabIndex={0} className={fill ? "flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-1" : "flex max-h-[28rem] flex-col gap-2 overflow-y-auto p-1"} data-testid="conversation-log">
      {hasOlder ? <Button size="sm" variant="secondary" className="self-center" isDisabled={loadingOlder} onPress={onLoadOlder}>{loadingOlder ? "Loading…" : "Show earlier messages"}</Button> : null}
      <ul className="flex flex-col gap-2">
        {entries.map((e, index) => {
          switch (e.kind) {
            case "user":
              return (
                <li key={e.key} className="ml-8 self-end rounded-[var(--nx-radius-md)] bg-[var(--nx-surface-3)] p-2 text-sm" data-testid="user-message">
                  <p className="whitespace-pre-wrap break-words">{e.text}</p>
                  <p className="mt-1 text-xs text-[var(--nx-ink-2)]">You · {time(e.at)}{e.stepIndex !== null ? " · sent while the agent worked" : ""}</p>
                </li>
              );
            case "agent":
              return (
                <li key={e.key} className="mr-8 self-start rounded-[var(--nx-radius-md)] border border-[var(--nx-line)] p-2 text-sm" data-testid="agent-message">
                  <p className="whitespace-pre-wrap break-words">{e.text}</p>
                  <p className="mt-1 text-xs text-[var(--nx-ink-2)]">Agent · {time(e.at)}</p>
                  <div className="mt-1 flex flex-wrap items-start gap-2 text-xs">
                    <RunPromptDisclosure executionId={e.turnId} />
                    <LabelMenu executionId={e.turnId} {...(teach ? { onTeach: () => { setTeaching({ turnId: e.turnId, next: nextOwnerMessage(entries, index) }); } } : {})} />
                    {teach ? <Button size="sm" variant="secondary" onPress={() => { setTeaching({ turnId: e.turnId, next: nextOwnerMessage(entries, index) }); }}>Teach this</Button> : null}
                  </div>
                </li>
              );
            case "tool":
              return <ToolEntry key={e.key} entry={e} />;
            case "approval":
              return renderApproval ? <li key={e.key} className="list-none" data-testid="inline-approval"><ul className="flex flex-col">{renderApproval(e)}</ul></li> : null;
            case "note":
              return <NoteEntry key={e.key} note={e.note} {...(noteActions ? { actions: noteActions } : {})} current={e === lastBlocked} />;
            case "platform_note":
              return (
                <li key={e.key} className="mx-6 rounded-[var(--nx-radius-md)] border border-dashed border-[var(--nx-line)] p-2 text-center text-sm text-[var(--nx-ink-2)]" data-testid="platform-note" data-kind={e.noteKind}>
                  <p role="note"><span className="font-medium">Platform note</span> · {e.noteKind === "denial" ? "the agent was told not to try that action again" : "the agent was reminded to try another way or to say the work is not done"} ({e.code})</p>
                </li>
              );
            case "turn_end":
              return (
                <li key={e.key} className="py-1 text-center text-sm text-[var(--nx-status-attention-ink)]" data-testid="turn-end" data-state={e.state}>
                  <p role="status">{e.state === "cancelled" ? "Stopped." : e.state === "interrupted" ? "Interrupted." : "The reply did not finish."} {e.reason}</p>
                </li>
              );
            case "rejected":
              return (
                <li key={e.key} className="py-1 text-center text-sm text-[var(--nx-status-attention-ink)]" data-testid="turn-rejected">
                  <p role="status">That message was not sent: the conversation is too long for the model to take it. Its text is back in the box.</p>
                </li>
              );
            case "not_delivered":
              return (
                <li key={e.key} className="ml-8 self-end rounded-[var(--nx-radius-md)] border border-dashed border-[var(--nx-line)] p-2 text-sm" data-testid="not-delivered">
                  <p className="whitespace-pre-wrap break-words text-[var(--nx-ink-2)]">{e.text}</p>
                  <p className="mt-1 text-xs text-[var(--nx-status-attention-ink)]">Not delivered: the agent was deleted</p>
                </li>
              );
          }
        })}
        {working ? (
          <li className="mr-8 self-start py-1 text-sm text-[var(--nx-ink-2)]" data-testid="agent-working">
            <div role="status" aria-live="polite" className="flex items-center gap-2">
              <span className="nx-working-dots" aria-hidden="true"><i /><i /><i /></span>
              <span>{working}</span>
            </div>
          </li>
        ) : null}
        <li ref={end} aria-hidden="true" className="h-0" />
      </ul>
      {teach ? <TeachDialog open={teaching !== null} agentId={teach.agentId} link={{ executionId: teaching?.turnId, conversationId: teach.conversationId }} nextMessage={teaching?.next ?? null} onClose={() => { setTeaching(null); }} /> : null}
    </div>
  );
}
