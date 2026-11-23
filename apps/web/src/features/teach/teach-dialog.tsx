import { Button } from "@heroui/react";
import type { MemoryTeach } from "@nexus/contracts";
import { useEffect, useId, useState } from "react";
import { ApiError } from "../../shared/api/client";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState, SuccessState } from "../../shared/ui/states";
import { useTeachMemory } from "../agents/memory/api";
import { teachBody, teachDraft } from "./model/teach-draft";

/** What the server said about a refused lesson, in plain words. */
export function teachErrorMessage(error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  if (error.code === "MEMORY_DISABLED") return "This agent does not remember between tasks. Turn memory on in its settings to teach it.";
  if (error.code === "MEMORY_CEILING_REACHED") return "Memory is full. Delete some notes first.";
  if (error.code === "MEMORY_DUPLICATE") return `That is already saved as ${(typeof error.context?.["ref"] === "string" ? error.context["ref"] : "another note")}.`;
  return null;
}

/** "Teach this": the owner writes what the agent should remember (a lesson or a preference), linked to the reply it follows. */
export function TeachDialog({ open, agentId, link, nextMessage, onClose }: { open: boolean; agentId: string; link: { executionId?: string | undefined; conversationId?: string | undefined }; nextMessage: string | null; onClose: () => void }) {
  const id = useId();
  const teach = useTeachMemory(agentId);
  const initial = teachDraft(nextMessage);
  const [content, setContent] = useState(initial.content);
  const [type, setType] = useState<MemoryTeach["type"]>(initial.type);
  useEffect(() => { if (open) { const d = teachDraft(nextMessage); setContent(d.content); setType(d.type); teach.reset(); } }, [open]);
  const known = teachErrorMessage(teach.error);
  return (
    <Dialog open={open} title="Teach this" onClose={onClose}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (content.trim() !== "") teach.mutate(teachBody({ content, type }, link));
        }}
      >
        <p className="text-sm text-[var(--nx-ink-2)]">The agent will remember this from now on. It is used at once, and you can edit or delete it in the agent's Memory tab.</p>
        <label htmlFor={`${id}-text`} className="font-medium">What should it remember?</label>
        <textarea id={`${id}-text`} className="nx-field min-h-24 p-2 text-sm" maxLength={4000} value={content} onChange={(e) => { setContent(e.target.value); }} />
        <fieldset className="flex flex-wrap gap-4">
          <legend className="font-medium">Kind of note</legend>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name={`${id}-type`} checked={type === "lesson"} onChange={() => { setType("lesson"); }} />Lesson (what to do instead)</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name={`${id}-type`} checked={type === "preference"} onChange={() => { setType("preference"); }} />Preference (how you like things)</label>
        </fieldset>
        {known ? <p role="alert" className="text-sm text-[var(--nx-status-danger)]">{known}</p> : teach.isError ? <ErrorState error={teach.error} title="Could not save it" /> : null}
        {teach.isSuccess ? <SuccessState title="Saved. The agent will use it." /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={onClose}>{teach.isSuccess ? "Close" : "Cancel"}</Button>
          <Button type="submit" variant="primary" isDisabled={content.trim() === "" || teach.isPending || teach.isSuccess}>{teach.isPending ? "Saving…" : "Teach"}</Button>
        </div>
      </form>
    </Dialog>
  );
}
