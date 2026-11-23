import { Button } from "@heroui/react";
import { USAGE_NOTE_MAX } from "@nexus/contracts";
import { useEffect, useId, useState } from "react";
import { ApiError } from "../../shared/api/client";

/** What the server said about a note that was refused (`NOTE_TOO_LONG` → a plain sentence), or null. */
export function noteErrorMessage(error: unknown): string | null {
  if (!error) return null;
  if (error instanceof ApiError && error.code === "NOTE_TOO_LONG") return `A note can have at most ${String(USAGE_NOTE_MAX)} characters.`;
  return error instanceof Error ? error.message : "Could not save the note.";
}

/**
 * The owner's "when to use it" note (spec 004, FR-024): up to 200 characters, shown to the agent on its resource card. An empty note is
 * removed. The counter and the limit are advisory; the server decides.
 */
export function UsageNoteField({ label = "When should an agent use this?", value, isSaving, error, onSave }: { label?: string; value: string | null; isSaving: boolean; error: unknown; onSave: (note: string | null) => void }) {
  const id = useId();
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => { setDraft(value ?? ""); }, [value]);
  const trimmed = draft.trim();
  const dirty = trimmed !== (value ?? "");
  const tooLong = trimmed.length > USAGE_NOTE_MAX;
  const message = tooLong ? `A note can have at most ${String(USAGE_NOTE_MAX)} characters.` : noteErrorMessage(error);
  return (
    <form
      className="flex flex-col gap-1"
      aria-label="Usage note"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !tooLong) onSave(trimmed === "" ? null : trimmed);
      }}
    >
      <label htmlFor={`${id}-note`} className="font-medium">{label}</label>
      <span className="text-sm text-[var(--nx-ink-2)]">Agents read this next to the resource's name. Example: "use for invoices only".</span>
      <textarea id={`${id}-note`} className="nx-field min-h-16 p-2 text-sm" value={draft} aria-invalid={message !== null} aria-describedby={`${id}-count`} onChange={(e) => { setDraft(e.target.value); }} />
      <div className="flex flex-wrap items-center gap-2">
        <span id={`${id}-count`} className={tooLong ? "text-sm text-[var(--nx-status-danger)]" : "text-sm text-[var(--nx-ink-2)]"} data-testid="note-counter">{String(trimmed.length)} / {String(USAGE_NOTE_MAX)}</span>
        <Button type="submit" size="sm" variant="secondary" isDisabled={!dirty || tooLong || isSaving}>{isSaving ? "Saving…" : "Save note"}</Button>
      </div>
      {message ? <span role="alert" className="text-sm text-[var(--nx-status-danger)]">{message}</span> : null}
    </form>
  );
}
