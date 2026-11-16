import { Button } from "@heroui/react";
import { MAX_TASK_CHARS, type AgentSummary } from "@nexus/contracts";
import { useState } from "react";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { useSubmitExecution } from "../agents/api";

export function RunTaskDialog({ agent, onClose, onSubmitted }: { agent: AgentSummary | null; onClose: () => void; onSubmitted: (executionId: string) => void }) {
  const submit = useSubmitExecution();
  const [task, setTask] = useState("");
  const trimmed = task.trim();
  const close = () => { setTask(""); submit.reset(); onClose(); };
  return (
    <Dialog open={!!agent} title={`Run a task with ${agent?.name ?? ""}`} onClose={close}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!agent || trimmed.length === 0) return;
          submit.mutate({ agentId: agent.id, task: trimmed }, { onSuccess: (r) => { setTask(""); onSubmitted(r.executionId); } });
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          Task
          <textarea
            value={task}
            onChange={(e) => { setTask(e.target.value); }}
            rows={5}
            maxLength={MAX_TASK_CHARS}
            required
            className="rounded-[var(--nx-radius-md)] border border-separator bg-background p-2"
          />
          <span className="text-xs text-muted">{task.length.toLocaleString()} / {MAX_TASK_CHARS.toLocaleString()}</span>
        </label>
        {submit.isError ? <ErrorState error={submit.error} title="Could not start the task" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={submit.isPending || trimmed.length === 0}>Run task</Button>
        </div>
      </form>
    </Dialog>
  );
}
