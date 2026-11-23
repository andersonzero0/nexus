import { Button } from "@heroui/react";
import type { PromptPreview } from "@nexus/contracts";
import { useId, useState } from "react";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { usePromptPreview } from "./api";

const LAYER_LABEL = { base: "Base rules", context: "Today and you", card: "Where you work", memory: "Memory notes", instructions: "Your instructions" } as const;
const LEFT_OUT_REASON = { group_not_selected: "not relevant to this request", over_budget: "over the tool budget", pin_not_permitted: "pinned, but the agent may not use it", not_usable: "not usable now" } as const;

/** What the model would receive, as a view of one server answer (the preview and a run share the same assembly). */
export function PreviewView({ preview }: { preview: PromptPreview }) {
  const textId = useId();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-3" data-testid="prompt-preview">
      {!preview.fits ? (
        <p role="alert" className="text-[var(--nx-status-danger)]" data-testid="preview-not-fitting">
          This prompt does not fit the model's context window{preview.limitTokens !== null ? ` (limit about ${String(preview.limitTokens)} tokens)` : ""}. Shorten the instructions or choose a model with a larger window.
        </p>
      ) : null}
      <section aria-label="Layers">
        <h4 className="font-medium">Layers · about {String(preview.totalTokens)} tokens</h4>
        <ol className="mt-1 flex flex-col gap-1 text-sm" data-testid="preview-layers">
          {preview.layers.map((l) => (
            <li key={l.kind} className="flex justify-between gap-4"><span>{LAYER_LABEL[l.kind]}</span><span className="tabular-nums text-[var(--nx-ink-2)]">{String(l.tokens)} tokens</span></li>
          ))}
        </ol>
        {preview.reductions.length > 0 ? <p className="mt-1 text-sm text-[var(--nx-status-warning)]">Shortened to fit: {preview.reductions.join(", ")}</p> : null}
      </section>
      <section aria-label="Tools">
        <h4 className="font-medium">Tools · about {String(preview.tools.totalTokens)} tokens</h4>
        {!preview.sampleRequestUsed ? <p className="text-sm text-[var(--nx-ink-2)]" data-testid="preview-empty-request-note">Selection shown for an empty request. Type a sample request to see what would be chosen for it.</p> : null}
        <p className="text-sm" data-testid="preview-tools-sent">Sent: {preview.tools.sent.length > 0 ? preview.tools.sent.map((t) => t.key).join(", ") : "none"}</p>
        {preview.tools.leftOut.length > 0 ? (
          <ul className="text-sm text-[var(--nx-ink-2)]" aria-label="Tools left out" data-testid="preview-tools-left-out">
            {preview.tools.leftOut.map((t) => (<li key={`${t.key}:${t.reason}`}>{t.key}: {LEFT_OUT_REASON[t.reason]}</li>))}
          </ul>
        ) : null}
      </section>
      {preview.memory.length > 0 ? <p className="text-sm">Memory notes: {preview.memory.map((m) => `${m.ref} (${m.type})`).join(", ")}</p> : null}
      <div>
        <button type="button" className="underline" aria-expanded={open} aria-controls={textId} onClick={() => { setOpen((v) => !v); }}>{open ? "Hide the full text" : "Show the full text"}</button>
        {open ? <pre id={textId} className="nx-card mt-2 max-h-96 overflow-auto whitespace-pre-wrap p-3 text-sm" tabIndex={0} role="region" aria-label="The full prompt text" data-testid="preview-system">{preview.system}</pre> : null}
      </div>
      <p className="text-xs text-[var(--nx-ink-2)]">Based on the agent's current access: renamed or removed resources show as they are now.</p>
    </div>
  );
}

/** "Preview" of the agent's prompt for a sample request. Nothing is stored. */
export function PromptPreviewPanel({ agentId }: { agentId: string }) {
  const id = useId();
  const [sample, setSample] = useState("");
  const preview = usePromptPreview(agentId);
  return (
    <section aria-label="Preview" className="nx-card flex flex-col gap-3 p-3" data-testid="prompt-preview-panel">
      <h3 className="font-semibold">Preview</h3>
      <p className="text-sm text-[var(--nx-ink-2)]">See exactly what the model would receive for a request, without running anything.</p>
      <label htmlFor={`${id}-sample`} className="font-medium">Sample request (optional)</label>
      <textarea id={`${id}-sample`} className="nx-field min-h-20 p-2 text-sm" maxLength={4000} value={sample} onChange={(e) => { setSample(e.target.value); }} />
      <div>
        <Button size="sm" variant="secondary" isDisabled={preview.isPending} onPress={() => { preview.mutate(sample.trim() === "" ? {} : { sampleRequest: sample }); }}>{preview.isPending ? "Building…" : "Show preview"}</Button>
      </div>
      {preview.isPending ? <LoadingState label="Building the preview…" /> : null}
      {preview.isError ? <ErrorState error={preview.error} title="Could not build the preview" /> : null}
      {preview.data ? <PreviewView preview={preview.data} /> : null}
    </section>
  );
}
