import { Button } from "@heroui/react";
import { MAX_TITLE_CHARS } from "@nexus/contracts";
import { useId, useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useDeleteConversation, usePatchConversation } from "./api";

/** Rename (FR-003): the owner's title replaces the automatic one and later messages never overwrite it. */
export function RenameDialog({ conversationId, title, open, onClose }: { conversationId: string; title: string; open: boolean; onClose: () => void }) {
  const patch = usePatchConversation(conversationId);
  const [value, setValue] = useState(title);
  const id = useId();
  const trimmed = value.trim();
  const close = (): void => { patch.reset(); onClose(); };
  return (
    <Dialog open={open} title="Rename conversation" onClose={close}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmed.length === 0) return;
          patch.mutate({ title: trimmed }, { onSuccess: close });
        }}
      >
        <label htmlFor={id} className="flex flex-col gap-1 text-sm">
          Title
          <input id={id} className="nx-field p-2" value={value} maxLength={MAX_TITLE_CHARS} required onChange={(e) => { setValue(e.target.value); }} />
        </label>
        {patch.isError ? <ErrorState error={patch.error} title="Could not rename" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={patch.isPending || trimmed.length === 0}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Delete asks first: the conversation, its tool entries, captures and files go; the audit trail stays (FR-023). */
export function DeleteConversationDialog({ conversationId, title, open, onClose, onDeleted }: { conversationId: string; title: string; open: boolean; onClose: () => void; onDeleted: () => void }) {
  const remove = useDeleteConversation(conversationId);
  const close = (): void => { remove.reset(); onClose(); };
  return (
    <Dialog open={open} title="Delete conversation?" onClose={close}>
      <div className="flex flex-col gap-4">
        <p>“{title}” and everything in it will be deleted: its messages, the tools the agent used, and their captures. The audit trail of what the agent did is kept.</p>
        {remove.isError ? <ErrorState error={remove.error} title="Could not delete the conversation" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button variant="danger" isDisabled={remove.isPending} onPress={() => { remove.mutate(undefined, { onSuccess: () => { onDeleted(); } }); }}>Delete conversation</Button>
        </div>
      </div>
    </Dialog>
  );
}
