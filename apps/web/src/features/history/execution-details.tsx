import { Button } from "@heroui/react";
import type { ExecutionDetail, ExecutionStep, ToolInvocation } from "@nexus/contracts";
import { useState } from "react";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { StatusMark } from "../../shared/ui/status-mark";
import { EmptyState, ErrorState, LoadingState } from "../../shared/ui/states";
import { useApprovals } from "../approvals/api";
import { useExecutionSteps, useToolInvocations, useToolOutput } from "./api";
import { DeleteExecutionDialog } from "./delete-dialog";
import { fmtBytes, fmtCost, fmtDuration } from "./format";
import { ModelCallDialog } from "./model-call";

const TOOL_TONE: Record<ToolInvocation["status"], "success" | "danger" | "warning" | "neutral"> = {
  requested: "neutral", denied: "danger", awaiting_approval: "warning", held: "warning", executing: "neutral",
  succeeded: "success", failed: "danger", outcome_unknown: "danger", cancelled: "neutral", rejected: "danger",
};
const callMs = (c: ToolInvocation): number | null => (c.startedAt && c.endedAt ? Math.max(0, Date.parse(c.endedAt) - Date.parse(c.startedAt)) : null);
const summaryText = (v: unknown): string => {
  if (Array.isArray(v)) return v.map((p: { type?: string; text?: string }) => (p.type === "text" ? (p.text ?? "") : `[${p.type ?? "content"}]`)).join("\n");
  return v === null || v === undefined ? "" : JSON.stringify(v);
};

function Usage({ d, steps }: { d: ExecutionDetail; steps: readonly ExecutionStep[] }) {
  const retries = steps.reduce((n, s) => n + s.retries, 0);
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-4" aria-label="Usage and cost" data-testid="usage">
      <div><dt className="text-[var(--nx-ink-2)]">Input tokens</dt><dd>{d.usage.inputTokens.toLocaleString()}</dd></div>
      <div><dt className="text-[var(--nx-ink-2)]">Output tokens</dt><dd>{d.usage.outputTokens.toLocaleString()}</dd></div>
      <div><dt className="text-[var(--nx-ink-2)]">Estimated cost</dt><dd data-testid="cost">{fmtCost(d.usage.estCostUsd)}</dd></div>
      <div><dt className="text-[var(--nx-ink-2)]">Model retries</dt><dd>{String(retries)}</dd></div>
      <div><dt className="text-[var(--nx-ink-2)]">Steps</dt><dd>{String(d.stepCount)}</dd></div>
      <div><dt className="text-[var(--nx-ink-2)]">Duration</dt><dd>{fmtDuration(d.durationMs)}</dd></div>
    </dl>
  );
}

function ToolOutputDialog({ executionId, call, onClose }: { executionId: string; call: ToolInvocation | null; onClose: () => void }) {
  const out = useToolOutput(executionId, call?.id ?? null);
  return (
    <Dialog open={call !== null} title={`Output · ${call?.toolKey ?? ""}`} onClose={onClose} wide>
      {out.isPending && call ? <LoadingState label="Loading the full output…" /> : null}
      {out.isError ? <ErrorState error={out.error} onRetry={() => void out.refetch()} /> : null}
      {out.isSuccess ? (
        <>
          <p className="mb-2 text-sm text-[var(--nx-ink-2)]">{fmtBytes(out.data.sizeBytes)}{out.data.truncatedForModel ? " · the agent only saw a shortened version of this" : ""}. Secrets are replaced with [REDACTED].</p>
          <pre className="nx-pre max-h-96 overflow-auto p-3 text-xs" tabIndex={0} data-testid="tool-output">{out.data.text}</pre>
        </>
      ) : null}
      <div className="mt-4 flex justify-end"><Button variant="secondary" onPress={onClose}>Close</Button></div>
    </Dialog>
  );
}

/** What happened in a finished run, readable without raw logs: usage and cost, steps, tool calls, approvals, errors and retries. */
export function ExecutionDetails({ detail }: { detail: ExecutionDetail }) {
  const steps = useExecutionSteps(detail.id);
  const calls = useToolInvocations(detail.id);
  const approvals = useApprovals({ executionId: detail.id });
  const [inspectStep, setInspectStep] = useState<ExecutionStep | null>(null);
  const [outputOf, setOutputOf] = useState<ToolInvocation | null>(null);
  const [deleting, setDeleting] = useState(false);
  const unknown = (calls.data ?? []).filter((c) => c.status === "outcome_unknown");

  return (
    <section aria-label="Execution details" className="flex flex-col gap-5" data-testid="execution-details">
      {detail.state === "interrupted" ? (
        <div role="alert" className="nx-card nx-card-danger p-4" data-testid="interrupted-note">
          <p className="font-semibold">This run was interrupted</p>
          <p className="text-sm">NEXUS or the agent runtime stopped while it was running. Everything recorded before that is kept below. Nothing was run a second time.</p>
          {unknown.length > 0 ? <p className="mt-1 text-sm">{String(unknown.length)} tool call{unknown.length === 1 ? "" : "s"} may or may not have taken effect — check the affected resource before running this task again.</p> : null}
        </div>
      ) : null}

      {steps.isSuccess ? <Usage d={detail} steps={steps.data} /> : null}

      <div>
        <h2 className="mb-2 text-[length:var(--nx-text-lg)]">Steps</h2>
        {steps.isPending ? <LoadingState label="Loading steps…" /> : steps.isError ? <ErrorState error={steps.error} onRetry={() => void steps.refetch()} /> : steps.data.length === 0 ? <EmptyState title="No steps recorded" description="The run ended before the agent's first model call." /> : (
          <ol className="flex flex-col gap-2" aria-label="Steps">
            {steps.data.map((s) => (
              <li key={s.id} className="nx-card flex flex-wrap items-center justify-between gap-2 p-3" data-testid="step">
                <span>
                  <span className="font-medium">Step {String(s.index + 1)}</span> <span className="text-sm text-[var(--nx-ink-2)]">{s.modelId} · {s.stopReason ?? s.status} · {String(s.usage.inputTokens)} in / {String(s.usage.outputTokens)} out · {fmtCost(s.estCostUsd)}{s.retries > 0 ? ` · ${String(s.retries)} retr${s.retries === 1 ? "y" : "ies"}` : ""}</span>
                </span>
                {s.captureAvailable ? (
                  <Button size="sm" variant="secondary" aria-label={`Inspect model call of step ${String(s.index + 1)}`} onPress={() => { setInspectStep(s); }}>Inspect model call</Button>
                ) : (
                  <span className="text-sm text-[var(--nx-ink-2)]">Model call not stored</span>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div>
        <h2 className="mb-2 text-[length:var(--nx-text-lg)]">Tool calls</h2>
        {calls.isPending ? <LoadingState label="Loading tool calls…" /> : calls.isError ? <ErrorState error={calls.error} onRetry={() => void calls.refetch()} /> : calls.data.length === 0 ? <EmptyState title="No tool calls" description="The agent answered without using any tool." /> : (
          <ul className="flex flex-col gap-2" aria-label="Tool calls">
            {calls.data.map((c) => (
              <li key={c.id} className="nx-card flex flex-col gap-1 p-3" data-testid="tool-call" data-status={c.status}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{c.toolKey}</span>
                  {c.status === "outcome_unknown" ? <StatusMark domain="execution" value="outcome_unknown" /> : <Chip tone={TOOL_TONE[c.status]}>{c.status.replaceAll("_", " ")}</Chip>}
                  <span className="text-sm text-[var(--nx-ink-2)]">{fmtDuration(callMs(c))}</span>
                  {c.truncated ? <Chip tone="warning">Output shortened</Chip> : null}
                </div>
                {c.status === "outcome_unknown" ? <p className="text-sm">The platform stopped while this ran, so it cannot tell whether it took effect. It was not run again.</p> : null}
                {c.decisionReason && (c.status === "denied" || c.status === "rejected") ? <p className="text-sm text-[var(--nx-ink-2)]">{c.decisionReason}</p> : null}
                {c.error ? <p className="text-sm" role="note">{c.error.code}: {c.error.message}</p> : null}
                {c.resultSummary !== null ? <p className="line-clamp-3 whitespace-pre-wrap break-words text-sm text-[var(--nx-ink-2)]">{summaryText(c.resultSummary).slice(0, 400)}</p> : null}
                {c.status === "succeeded" ? <div><Button size="sm" variant="secondary" aria-label={`Full output of ${c.toolKey}`} onPress={() => { setOutputOf(c); }}>{c.truncated ? "See full output" : "See output"}</Button></div> : null}
              </li>
            ))}
          </ul>
        )}
      </div>

      {approvals.isSuccess && approvals.data.length > 0 ? (
        <div>
          <h2 className="mb-2 text-[length:var(--nx-text-lg)]">Approvals</h2>
          <ul className="flex flex-col gap-2" aria-label="Approvals of this execution">
            {approvals.data.map((a) => (
              <li key={a.id} className="nx-card p-3 text-sm" data-testid="approval-row">
                <span className="font-medium">{a.operation}</span> {a.resource ? <>on {a.resource.name} </> : null}· {a.status}{a.decisionNote ? ` — “${a.decisionNote}”` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="flex justify-end">
        <Button variant="danger-soft" onPress={() => { setDeleting(true); }}>Delete this execution</Button>
      </div>

      <ModelCallDialog executionId={detail.id} stepId={inspectStep?.id ?? null} stepNumber={(inspectStep?.index ?? 0) + 1} onClose={() => { setInspectStep(null); }} />
      <ToolOutputDialog executionId={detail.id} call={outputOf} onClose={() => { setOutputOf(null); }} />
      <DeleteExecutionDialog executionId={detail.id} open={deleting} onClose={() => { setDeleting(false); }} />
    </section>
  );
}
