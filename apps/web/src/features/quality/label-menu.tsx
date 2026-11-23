import { Button } from "@heroui/react";
import { OWNER_LABELS, type OwnerLabel } from "@nexus/contracts";
import { useId, useState } from "react";
import { ErrorState } from "../../shared/ui/states";
import { useAddLabel, useExecutionLabels, useRemoveLabel } from "./api";

export const LABEL_TEXT: Record<OwnerLabel, string> = {
  invented: "Made something up",
  done_without_doing: "Said it was done without doing it",
  beyond_request: "Did more than I asked",
  other: "Something else",
};

/** The panel behind "Mark a problem": pick a label (2 clicks in all), optionally add a note, remove a label, then offer "Teach this". */
function LabelPanel({ executionId, onTeach }: { executionId: string; onTeach?: (() => void) | undefined }) {
  const id = useId();
  const labels = useExecutionLabels(executionId);
  const add = useAddLabel(executionId);
  const remove = useRemoveLabel(executionId);
  const [note, setNote] = useState("");
  const [justLabelled, setJustLabelled] = useState(false);
  const has = new Set((labels.data ?? []).map((l) => l.label));
  return (
    <div className="nx-card flex flex-col gap-2 p-2" role="group" aria-label="What went wrong">
      <ul className="flex flex-col gap-1">
        {OWNER_LABELS.map((l) => (
          <li key={l}>
            <button
              type="button"
              className="nx-btn-quiet text-left text-sm"
              aria-pressed={has.has(l)}
              disabled={add.isPending || remove.isPending}
              onClick={() => {
                if (has.has(l)) { remove.mutate(l); return; }
                add.mutate({ label: l, ...(note.trim() !== "" ? { note: note.trim() } : {}) }, { onSuccess: () => { setJustLabelled(true); setNote(""); } });
              }}
            >
              {has.has(l) ? "✓ " : ""}{LABEL_TEXT[l]}
            </button>
          </li>
        ))}
      </ul>
      <label htmlFor={`${id}-note`} className="text-xs text-[var(--nx-ink-2)]">Note (optional, added to the next label you pick)</label>
      <input id={`${id}-note`} className="nx-field p-1 text-sm" maxLength={500} value={note} onChange={(e) => { setNote(e.target.value); }} />
      {add.isError ? <ErrorState error={add.error} title="Could not save the label" /> : null}
      {remove.isError ? <ErrorState error={remove.error} title="Could not remove the label" /> : null}
      {justLabelled && onTeach ? (
        <div className="flex items-center gap-2 text-sm" data-testid="label-teach-offer">
          <span>Want the agent to remember the right way?</span>
          <Button size="sm" variant="secondary" onPress={onTeach}>Teach this</Button>
        </div>
      ) : null}
    </div>
  );
}

/** "Mark a problem" on an agent reply or a finished run (spec 004, FR-060). Nothing is fetched until it is opened. */
export function LabelMenu({ executionId, onTeach }: { executionId: string; onTeach?: (() => void) | undefined }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="flex flex-col gap-1" data-testid="label-menu">
      <Button size="sm" variant="secondary" aria-expanded={open} aria-controls={panelId} onPress={() => { setOpen((v) => !v); }}>Mark a problem</Button>
      <div id={panelId}>{open ? <LabelPanel executionId={executionId} onTeach={onTeach} /> : null}</div>
    </div>
  );
}
