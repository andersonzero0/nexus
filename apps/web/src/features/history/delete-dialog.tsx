import { Button } from "@heroui/react";
import { useNavigate } from "@tanstack/react-router";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useDeleteExecution } from "./api";

/** Deleting history is permanent for events, steps and captures; the audit trail stays (stated in the dialog). */
export function DeleteExecutionDialog({ executionId, open, onClose }: { executionId: string; open: boolean; onClose: () => void }) {
  const del = useDeleteExecution();
  const navigate = useNavigate();
  return (
    <Dialog open={open} title="Delete this execution?" onClose={onClose}>
      <p className="mb-2 text-sm">Its timeline, steps, tool results, model calls and screenshots are removed for good. The audit trail keeps a record that it ran and that you deleted it.</p>
      {del.isError ? <ErrorState error={del.error} title="Could not delete" /> : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="secondary" onPress={onClose}>Keep it</Button>
        <Button
          variant="danger"
          isDisabled={del.isPending}
          onPress={() => {
            del.mutate(executionId, {
              onSuccess: () => {
                onClose();
                void navigate({ to: "/executions" });
              },
            });
          }}
        >
          {del.isPending ? "Deleting…" : "Delete execution"}
        </Button>
      </div>
    </Dialog>
  );
}
