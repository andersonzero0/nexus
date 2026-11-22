import { Button } from "@heroui/react";
import { MAX_HANDOFF_NOTE_CHARS, type Handoff } from "@nexus/contracts";
import { useId, useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useCancelHandoff, useConfirmHandoff, useStartHandoff } from "./api";

export interface HandoffDialogProps {
  readonly conversationId: string;
  /** `ConversationDetail.handoff`: the latest handoff that is not final (generating, ready or failed). */
  readonly handoff: Handoff | null;
  readonly open: boolean;
  readonly onClose: () => void;
  /** Called with the id of the new conversation once the note is confirmed. */
  readonly onOpenConversation?: ((id: string) => void) | undefined;
}

/** The note is text the agent (or the owner) wrote: it lives in a textarea and is never rendered as HTML. */
function NoteForm({ conversationId, handoff, onClose, onOpenConversation }: { conversationId: string; handoff: Handoff; onClose: () => void; onOpenConversation?: ((id: string) => void) | undefined }) {
  const [note, setNote] = useState(handoff.draft ?? "");
  const confirm = useConfirmHandoff(conversationId);
  const cancel = useCancelHandoff(conversationId);
  const id = useId();
  const trimmed = note.trim();
  const tooLong = note.length > MAX_HANDOFF_NOTE_CHARS;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (trimmed.length === 0 || tooLong) return;
        confirm.mutate({ handoffId: handoff.id, note: trimmed }, { onSuccess: (r) => { onClose(); onOpenConversation?.(r.conversation.id); } });
      }}
    >
      <label htmlFor={id} className="flex flex-col gap-1 text-sm">
        {handoff.mode === "agent" ? "The agent's note. Read it, change what is wrong, then start the new conversation." : "Write what the new conversation needs to know."}
        <textarea id={id} className="nx-field p-2" rows={12} value={note} data-testid="handoff-note" aria-invalid={tooLong} onChange={(e) => { setNote(e.target.value); }} />
      </label>
      <p className="text-xs text-[var(--nx-ink-2)]">Only this note carries over: the new conversation does not see the earlier messages. {note.length.toLocaleString()} / {MAX_HANDOFF_NOTE_CHARS.toLocaleString()}</p>
      {confirm.isError ? <ErrorState error={confirm.error} title="Could not start the new conversation" /> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" isDisabled={cancel.isPending || confirm.isPending} onPress={() => { cancel.mutate(handoff.id, { onSuccess: onClose }); }}>Discard note</Button>
        <Button type="submit" isDisabled={confirm.isPending || trimmed.length === 0 || tooLong}>Start new conversation</Button>
      </div>
    </form>
  );
}

/** Continue a long conversation in a new one (FR-026, FR-027): generate → edit → confirm, with cancel, retry and "Write it myself". */
export function HandoffDialog({ conversationId, handoff, open, onClose, onOpenConversation }: HandoffDialogProps) {
  const start = useStartHandoff(conversationId);
  const cancel = useCancelHandoff(conversationId);
  const status = handoff?.status ?? null;
  return (
    <Dialog open={open} title="Continue in a new conversation" onClose={onClose} wide>
      <div className="flex flex-col gap-4" data-testid="handoff-dialog" data-status={status ?? "none"}>
        {handoff && status === "ready" ? (
          <NoteForm key={handoff.id} conversationId={conversationId} handoff={handoff} onClose={onClose} onOpenConversation={onOpenConversation} />
        ) : handoff && status === "generating" ? (
          <>
            <p role="status">The agent is writing a handoff note. You can wait here or cancel it.</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onPress={onClose}>Close</Button>
              <Button variant="danger-soft" isDisabled={cancel.isPending} onPress={() => { cancel.mutate(handoff.id); }}>Cancel</Button>
            </div>
          </>
        ) : (
          <>
            {handoff && status === "failed" ? (
              <p role="alert" className="text-[var(--nx-status-danger-ink)]">
                The agent could not write the note{handoff.error ? `: ${handoff.error.message}` : ""}. Try again, or write it yourself.
              </p>
            ) : (
              <p>
                The new conversation starts from a note instead of the earlier messages. The agent can write a draft of what was done, what was decided and what comes next; you read it and
                change it before anything is created. This conversation stays as it is.
              </p>
            )}
            {start.isError ? <ErrorState error={start.error} title="Could not start the handoff" /> : null}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onPress={onClose}>Close</Button>
              <Button variant="secondary" isDisabled={start.isPending} onPress={() => { start.mutate("manual"); }}>Write it myself</Button>
              <Button isDisabled={start.isPending} onPress={() => { start.mutate("agent"); }}>{status === "failed" ? "Try again" : "Ask the agent to write it"}</Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
