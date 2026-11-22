import { Button } from "@heroui/react";
import type { ApprovalRequest } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { ErrorState } from "../../shared/ui/states";
import { describeRemaining, formatParams, isUrgent, OUTCOME_LABEL, remainingMs, STATUS_LABEL } from "./approval-model";
import { useDecideApproval } from "./api";
import { StatusMark } from "../../shared/ui/status-mark";

/** Re-renders every second while a countdown is showing. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => { setNow(Date.now()); }, 1000);
    return () => { clearInterval(t); };
  }, [active]);
  return now;
}

/**
 * One approval request: who asks, for what, on which resource, with which (masked) parameters, and the two decisions.
 * Approving runs exactly what is shown here (FR-041/FR-042); the note is the only thing the user can add.
 */
export function ApprovalCard({ approval, showExecutionLink = true, highlight = false, disabled = false }: { approval: ApprovalRequest; showExecutionLink?: boolean; highlight?: boolean; disabled?: boolean }) {
  const decide = useDecideApproval();
  const [note, setNote] = useState("");
  const noteId = useId();
  const pending = approval.status === "pending";
  const now = useNow(pending && approval.expiresAt !== null);
  const left = remainingMs(approval.expiresAt, now);
  const busy = decide.isPending || disabled;
  const submit = (decision: "approve" | "reject"): void => {
    decide.mutate({ id: approval.id, decision, ...(note.trim() ? { note: note.trim() } : {}) });
  };

  return (
    <li
      className={`flex flex-col gap-3 rounded-[var(--nx-radius-md)] border p-4 ${highlight ? "border-[var(--nx-status-attention)]" : "border-[var(--nx-line)]"}`}
      data-testid="approval-card"
      data-status={approval.status}
      data-approval-id={approval.id}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">
            <span data-testid="approval-agent">{approval.agent.name}</span> wants to run <code className="[font-family:var(--nx-font-mono)] text-sm" data-testid="approval-operation">{approval.operation}</code>
          </p>
          <p className="text-sm text-[var(--nx-ink-2)]">
            {approval.resource ? <>on <span data-testid="approval-resource">{approval.resource.name}</span> ({approval.resource.type})</> : "no resource"} · needs <code className="[font-family:var(--nx-font-mono)]">{approval.capabilityKey}</code> · asked {new Date(approval.requestedAt).toLocaleTimeString()}
            {showExecutionLink ? (
              approval.conversation ? (
                <> · <Link to="/" search={{ open: `agent:${approval.agent.id}`, conversation: approval.conversation.id }} className="underline" data-testid="approval-conversation-link">open the conversation</Link></>
              ) : (
                <> · <Link to="/executions/$executionId" params={{ executionId: approval.executionId }} className="underline">open the task</Link></>
              )
            ) : null}
          </p>
        </div>
        <StatusMark domain="approval" value={approval.status} />
      </div>

      <pre className="max-h-48 overflow-auto nx-pre p-2 text-xs" aria-label="Parameters" data-testid="approval-params">{formatParams(approval.paramsMasked)}</pre>
      <p className="text-xs text-[var(--nx-ink-2)]">Sensitive values are hidden. Approving runs exactly these parameters.</p>

      {pending ? (
        <>
          <p className={`text-sm ${isUrgent(left) ? "font-semibold" : "text-[var(--nx-ink-2)]"}`} data-testid="approval-expiry" data-urgent={isUrgent(left)}>{describeRemaining(left)}</p>
          <label htmlFor={noteId} className="flex flex-col gap-1 text-sm">
            Note (optional)
            <input id={noteId} maxLength={500} className="nx-field px-2 py-1 text-sm" value={note} onChange={(e) => { setNote(e.target.value); }} />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" isDisabled={busy} onPress={() => { submit("approve"); }}>Approve</Button>
            <Button size="sm" variant="danger-soft" isDisabled={busy} onPress={() => { submit("reject"); }}>Reject</Button>
          </div>
          {decide.isError ? <ErrorState error={decide.error} title="Could not record your decision" /> : null}
        </>
      ) : (
        <p className="text-sm text-[var(--nx-ink-2)]" data-testid="approval-result">
          {STATUS_LABEL[approval.status]}
          {approval.decidedAt ? ` at ${new Date(approval.decidedAt).toLocaleTimeString()}` : ""}
          {approval.outcome ? ` · ${OUTCOME_LABEL[approval.outcome]}` : ""}
          {approval.decisionNote ? ` · “${approval.decisionNote}”` : ""}
        </p>
      )}
    </li>
  );
}
