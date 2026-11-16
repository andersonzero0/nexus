import { Button } from "@heroui/react";
import { useState } from "react";
import { ErrorState, QueryState } from "../../../shared/ui/states";
import { useAgentMemory, useClearMemory, useDeleteMemoryItem } from "./api";

/** What a persistent-memory agent remembers: list, delete one note, or clear everything (with confirmation). */
export function MemoryPanel({ agentId }: { agentId: string }) {
  const memory = useAgentMemory(agentId);
  const del = useDeleteMemoryItem(agentId);
  const clear = useClearMemory(agentId);
  const [confirmingClear, setConfirmingClear] = useState(false);
  return (
    <section aria-label="Agent memory" className="mt-6 flex flex-col gap-3 border-t border-separator pt-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Memory</h3>
        {memory.data && memory.data.length > 0 ? (
          confirmingClear ? (
            <span className="flex items-center gap-2 text-sm">
              Clear all notes?
              <Button size="sm" variant="danger" isDisabled={clear.isPending} onPress={() => { clear.mutate(undefined, { onSettled: () => { setConfirmingClear(false); } }); }}>Yes, clear</Button>
              <Button size="sm" variant="secondary" onPress={() => { setConfirmingClear(false); }}>No</Button>
            </span>
          ) : (
            <Button size="sm" variant="danger-soft" onPress={() => { setConfirmingClear(true); }}>Clear memory</Button>
          )
        ) : null}
      </div>
      <QueryState query={memory} isEmpty={(items) => items.length === 0} empty={{ title: "Nothing remembered yet", description: "Notes the agent saves with memory.save appear here." }} loadingLabel="Loading memory…">
        {(items) => (
          <ul className="flex flex-col gap-2" aria-label="Memory notes">
            {items.map((item) => (
              <li key={item.id} className="flex items-start justify-between gap-3 rounded-[var(--nx-radius-md)] border border-separator p-3">
                <div>
                  <p className="whitespace-pre-wrap break-words text-sm">{item.content}</p>
                  <p className="text-xs text-muted">Saved {new Date(item.createdAt).toLocaleString()}</p>
                </div>
                <Button size="sm" variant="secondary" isDisabled={del.isPending} aria-label={`Delete note: ${item.content.slice(0, 40)}`} onPress={() => { del.mutate(item.id); }}>Delete</Button>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
      {del.isError ? <ErrorState error={del.error} title="Could not delete the note" /> : null}
      {clear.isError ? <ErrorState error={clear.error} title="Could not clear memory" /> : null}
    </section>
  );
}
