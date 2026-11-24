import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { captureImageUrl } from "../monitor/api";
import { TOOL_STATUS_LABEL, describeParams, type ChatEntry, type ToolEntryStatus } from "./model/project";

type Tool = Extract<ChatEntry, { kind: "tool" }>;

const TONE: Record<ToolEntryStatus, string> = {
  requested: "text-[var(--nx-ink-2)]",
  running: "text-[var(--nx-ink-2)]",
  succeeded: "text-[var(--nx-status-success-ink)]",
  failed: "text-[var(--nx-status-danger-ink)]",
  denied: "text-[var(--nx-status-danger-ink)]",
  waiting_for_approval: "text-[var(--nx-status-attention-ink)]",
  held: "text-[var(--nx-status-attention-ink)]",
  outcome_unknown: "text-[var(--nx-status-attention-ink)]",
  cancelled: "text-[var(--nx-ink-2)]",
};

const LIVE: readonly ToolEntryStatus[] = ["requested", "running", "waiting_for_approval", "held"];

/** One capture, readable in the chat and a link to the full image; a capture past its retention answers 404 and is shown as expired (FR-024). */
function Capture({ id }: { id: string }) {
  const [expired, setExpired] = useState(false);
  if (expired) return <span className="text-xs text-[var(--nx-ink-2)]">Capture expired</span>;
  return (
    <a href={captureImageUrl(id)} target="_blank" rel="noopener noreferrer" aria-label="Open capture at full size" className="block w-fit max-w-full">
      <img src={captureImageUrl(id)} alt="Capture taken during this call" loading="lazy" className="block h-auto max-h-96 w-auto max-w-full rounded-[var(--nx-radius-md)] border border-[var(--nx-line)]" onError={() => { setExpired(true); }} />
    </a>
  );
}

/**
 * A tool the agent used: one line while collapsed (tool, state), the timeline detail when expanded (arguments as masked by the
 * platform, result, error, links). Nothing the agent does is hidden in the chat (SC-004).
 */
export function ToolEntry({ entry }: { entry: Tool }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const live = LIVE.includes(entry.status);
  return (
    <li className="nx-card flex flex-col gap-1 px-2 py-1 text-sm" data-testid="tool-entry" data-status={entry.status} data-tool={entry.toolKey}>
      <button type="button" aria-expanded={open} aria-controls={panelId} className="flex w-full flex-wrap items-center gap-2 text-left" onClick={() => { setOpen((o) => !o); }}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
        <code className="[font-family:var(--nx-font-mono)]">{entry.toolKey}</code>
        <span className={`font-medium ${TONE[entry.status]}`}>{TOOL_STATUS_LABEL[entry.status]}</span>
        <span className="sr-only">{open ? "Hide details" : "Show details"}</span>
      </button>
      {entry.captureIds.length > 0 ? (
        <ul aria-label="Captures of this call" className="flex flex-col gap-2">
          {entry.captureIds.map((id) => <li key={id}><Capture id={id} /></li>)}
        </ul>
      ) : null}
      {open ? (
        <div id={panelId} className="flex flex-col gap-1 border-t border-[var(--nx-line)] pt-2">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-[var(--nx-ink-2)]">Arguments</dt>
            <dd className="break-words [font-family:var(--nx-font-mono)] text-xs">{describeParams(entry.paramsMasked) || "none"}</dd>
            {entry.resultSummary ? (<><dt className="text-[var(--nx-ink-2)]">Result</dt><dd className="break-words">{entry.resultSummary}</dd></>) : null}
            {entry.error ? (<><dt className="text-[var(--nx-ink-2)]">Error</dt><dd className="break-words">{entry.error.code}: {entry.error.message}</dd></>) : null}
            {entry.denyReason ? (<><dt className="text-[var(--nx-ink-2)]">Why not</dt><dd className="break-words">{entry.denyReason}</dd></>) : null}
            {entry.durationMs !== null ? (<><dt className="text-[var(--nx-ink-2)]">Took</dt><dd>{entry.durationMs.toLocaleString()} ms</dd></>) : null}
          </dl>
          <p>
            <Link to="/executions/$executionId" params={{ executionId: entry.turnId }} className="underline">{live ? "Watch it live" : entry.captureIds.length > 0 ? "Open the run and its captures" : "Open the run"}</Link>
          </p>
        </div>
      ) : null}
    </li>
  );
}
