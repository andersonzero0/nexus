import type { RunPromptRecord } from "@nexus/contracts";
import { useId, useState } from "react";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { useRunPrompt } from "./api";

const LAYER_LABEL = { base: "Base rules", context: "Today and you", card: "Where you work", memory: "Memory notes", instructions: "Your instructions" } as const;
const MODE_LABEL = { default: "Default", custom: "Custom", off: "Off" } as const;
const LEFT_OUT_LABEL = {
  group_not_selected: "not relevant to the request",
  over_budget: "over the tool budget",
  pin_not_permitted: "pinned, but not permitted",
  not_usable: "not usable",
} as const;

/** What the model received: base mode and version, the size of each layer, the full system text and the tools. Pure view of a record. */
export function RunPromptView({ record }: { record: RunPromptRecord }) {
  const textId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3" data-testid="run-prompt">
      <p data-testid="prompt-base">
        Base prompt: <strong>{MODE_LABEL[record.baseMode]}</strong>
        {record.baseVersion !== null ? <span> · version {String(record.baseVersion)}</span> : null}
        {record.baseMode === "off" ? <span> · the model got no platform rules</span> : null}
      </p>

      <section aria-label="Layers">
        <h3 className="font-medium">Layers (about {String(record.totalTokens)} tokens)</h3>
        <ul className="mt-1 flex flex-col gap-1 text-sm" data-testid="prompt-layers">
          {record.layers.map((l) => (
            <li key={l.kind} className="flex justify-between gap-4">
              <span>{LAYER_LABEL[l.kind]}</span>
              <span className="tabular-nums text-[var(--nx-ink-2)]">{String(l.tokens)} tokens</span>
            </li>
          ))}
        </ul>
        {record.reductions.length > 0 ? (
          <p className="mt-1 text-sm text-[var(--nx-status-warning)]" data-testid="prompt-reductions">Shortened to fit: {record.reductions.join(", ")}</p>
        ) : null}
      </section>

      <section aria-label="Tools">
        <h3 className="font-medium">Tools</h3>
        <p className="text-sm" data-testid="prompt-tools-sent">Sent ({String(record.toolsSent.length)}): {record.toolsSent.length > 0 ? record.toolsSent.join(", ") : "none"}</p>
        {record.toolsFound.length > 0 ? <p className="text-sm" data-testid="prompt-tools-found">Found during the run: {record.toolsFound.join(", ")}</p> : null}
        {record.aids.length > 0 ? <p className="text-sm text-[var(--nx-ink-2)]">Platform aids: {record.aids.join(", ")}</p> : null}
        {record.toolsLeftOut.length > 0 ? (
          <ul className="text-sm text-[var(--nx-ink-2)]" data-testid="prompt-tools-left-out" aria-label="Tools left out">
            {record.toolsLeftOut.map((t) => (<li key={t.key}>{t.key}: {LEFT_OUT_LABEL[t.reason]}</li>))}
          </ul>
        ) : null}
      </section>

      <p className="text-sm" data-testid="prompt-excerpt-chars">Long tool outputs are shown to the model cut to about {record.excerptChars.toLocaleString("en-US")} characters; the agent can read the rest by reference. Your timeline always has the full output.</p>

      {record.memory.length > 0 ? (
        <p className="text-sm" data-testid="prompt-memory">Memory notes used: {record.memory.map((m) => `${m.ref} (${m.type})`).join(", ")}</p>
      ) : null}
      {record.reminder ? <p className="text-sm" data-testid="prompt-reminder">A platform reminder was sent ({record.reminder.kind}).</p> : null}
      {record.frameRefresh ? <p className="text-sm text-[var(--nx-ink-2)]">The conversation's prompt was refreshed: {record.frameRefresh.replaceAll("_", " ")}.</p> : null}

      <div>
        <button type="button" className="underline" aria-expanded={open} aria-controls={textId} onClick={() => { setOpen((v) => !v); }}>
          {open ? "Hide the full text" : "Show the full text the model received"}
        </button>
        {open ? <pre id={textId} className="nx-card mt-2 max-h-96 overflow-auto whitespace-pre-wrap p-3 text-sm" tabIndex={0} role="region" aria-label="The full prompt text" data-testid="prompt-system">{record.system}</pre> : null}
      </div>
    </div>
  );
}

/** "Prompt" of a run or turn (FR-007). Runs that started before the feature say so instead of showing nothing. */
export function RunPromptPanel({ executionId }: { executionId: string }) {
  const q = useRunPrompt(executionId);
  if (q.isPending) return <LoadingState label="Loading the prompt…" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data === null) return <p className="text-sm text-[var(--nx-ink-2)]" data-testid="prompt-not-recorded">The prompt was not recorded: this run started before prompts were kept.</p>;
  return <RunPromptView record={q.data} />;
}

/** A closed-by-default section: the prompt is fetched only when the owner opens it. */
export function RunPromptDisclosure({ executionId }: { executionId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="nx-card p-3" data-testid="run-prompt-details" onToggle={(e) => { setOpen((e.currentTarget).open); }}>
      <summary className="cursor-pointer font-medium">Prompt</summary>
      <div className="mt-2">{open ? <RunPromptPanel executionId={executionId} /> : null}</div>
    </details>
  );
}
