import { Button } from "@heroui/react";
import type { Note } from "@nexus/contracts";

const ASPECT_LABEL: Record<string, string> = { instructions: "its instructions", model: "its model", provider: "its provider", tools: "its tools", grants: "what it may access", limits: "its limits", prompt: "how it is prompted" };

/** The text of a note. Notes are platform facts: they name what changed, never the values (FR-020). */
export function noteText(note: Note): string {
  switch (note.kind) {
    case "agent_changed": return `The agent changed: ${note.aspects.map((a) => ASPECT_LABEL[a] ?? a).join(", ")}. This reply uses the new setup.`;
    case "continue_blocked": return note.message;
    case "handoff_to": return `Continued in “${note.title}”.`;
    case "handoff_from": return `Continued from “${note.title}”.`;
  }
}

export interface NoteActions {
  /** A blocked hand-over: start the turn with the waiting messages (same refusals as a send). */
  readonly onResume?: () => void;
  /** Stop with no active turn: discard the waiting messages and give their text back. */
  readonly onDiscard?: () => void;
  /** The conversation is too long: continue in a new one with a handoff note. */
  readonly onHandoff?: () => void;
  readonly busy?: boolean;
}

/** A note in the chat. A `continue_blocked` note offers what the owner can do about it (Resume / Discard / handoff). */
export function NoteEntry({ note, actions = {}, current = false }: { note: Note; actions?: NoteActions; current?: boolean }) {
  const blocked = note.kind === "continue_blocked";
  const tooLong = blocked && note.code === "CONTEXT_WINDOW_EXCEEDED";
  return (
    <li className="flex flex-col items-center gap-2 py-1 text-center text-sm text-[var(--nx-ink-2)]" data-testid="note-entry" data-kind={note.kind}>
      <p role={blocked ? "alert" : "note"}>{noteText(note)}</p>
      {blocked && current ? (
        <div className="flex flex-wrap justify-center gap-2">
          {tooLong ? null : <Button size="sm" isDisabled={actions.busy === true || !actions.onResume} onPress={() => { actions.onResume?.(); }}>Resume</Button>}
          {tooLong && actions.onHandoff ? <Button size="sm" onPress={() => { actions.onHandoff?.(); }}>Continue in a new conversation</Button> : null}
          <Button size="sm" variant="secondary" isDisabled={actions.busy === true || !actions.onDiscard} onPress={() => { actions.onDiscard?.(); }}>Discard</Button>
        </div>
      ) : null}
    </li>
  );
}
