import { Button } from "@heroui/react";
import type { AgentPromptSettings, AgentPromptSettingsPatch, BaseMode } from "@nexus/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { ApiError } from "../../shared/api/client";
import { diffLines } from "../../shared/lib/line-diff";
import { ErrorState, LoadingState, SuccessState } from "../../shared/ui/states";
import { useAgentPromptSettings, useBasePrompt, useDismissPromptNotice, useSavePromptSettings } from "./api";
import { PromptPreviewPanel } from "./preview";
import { PromptTestPanel } from "./test-panel";
import { ToolSettings } from "./tool-settings";

const MODE_LABEL: Record<BaseMode, { title: string; hint: string }> = {
  default: { title: "Default", hint: "The platform's careful-work rules, kept up to date for you." },
  custom: { title: "Custom", hint: "Your own copy of the rules. It does not change when the platform updates the default." },
  off: { title: "Off", hint: "No platform rules and no date line: the agent receives only your instructions." },
};
const MODES: readonly BaseMode[] = ["default", "custom", "off"];

/** The patch for a base-mode change: Custom sends the edited text, other modes only the mode (the copy is kept). */
export function basePatch(mode: BaseMode, customText: string): AgentPromptSettingsPatch {
  return mode === "custom" ? { baseMode: "custom", customText } : { baseMode: mode };
}

/** What the "empty Custom text" error says: the server's code is CUSTOM_BASE_EMPTY, the page points to Off. */
export function customEmptyMessage(error: unknown): string | null {
  return error instanceof ApiError && error.code === "CUSTOM_BASE_EMPTY" ? "A Custom base cannot be empty. Choose Off if you want the agent to receive no platform rules." : null;
}

function NewerDefault({ settings, agentId }: { settings: AgentPromptSettings; agentId: string }) {
  const [comparing, setComparing] = useState(false);
  const dismiss = useDismissPromptNotice(agentId);
  const save = useSavePromptSettings(agentId);
  const current = useBasePrompt("current", comparing);
  if (!settings.newerDefault) return null;
  const diff = comparing && current.data ? diffLines(settings.customText ?? "", current.data.coreText) : null;
  return (
    <section aria-label="A newer default exists" className="nx-card nx-card-attention flex flex-col gap-2 p-3" data-testid="newer-default">
      <p>The platform's default rules have a newer version (v{String(settings.newerDefault.version)}). Your Custom copy is based on v{String(settings.customBasedOnVersion ?? 0)} and is unchanged.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" aria-expanded={comparing} onPress={() => { setComparing((v) => !v); }}>{comparing ? "Hide comparison" : "Compare"}</Button>
        <Button size="sm" variant="secondary" isDisabled={save.isPending} onPress={() => { save.mutate({ baseMode: "default" }); }}>Reset to the default</Button>
        <Button size="sm" variant="secondary" isDisabled={dismiss.isPending} onPress={() => { dismiss.mutate(); }}>Dismiss</Button>
      </div>
      {comparing && current.isPending ? <LoadingState label="Loading the default…" /> : null}
      {diff ? (
        <pre className="nx-card max-h-80 overflow-auto p-2 text-xs" tabIndex={0} role="region" aria-label="Your copy compared with the current default" data-testid="base-diff">
          {diff.map((l, i) => (
            <span key={i} className={l.type === "add" ? "block bg-[var(--nx-status-success-bg,transparent)]" : l.type === "remove" ? "block bg-[var(--nx-status-danger-bg,transparent)]" : "block"} data-diff={l.type}>
              {l.type === "add" ? "+ " : l.type === "remove" ? "− " : "  "}{l.line}
            </span>
          ))}
        </pre>
      ) : null}
      {dismiss.isError ? <ErrorState error={dismiss.error} title="Could not dismiss" /> : null}
    </section>
  );
}

function Form({ settings, agentId }: { settings: AgentPromptSettings; agentId: string }) {
  const id = useId();
  const [mode, setMode] = useState<BaseMode>(settings.baseMode);
  const [text, setText] = useState(settings.customText ?? "");
  const save = useSavePromptSettings(agentId);
  const current = useBasePrompt("current", mode === "custom" && settings.customText === null);
  useEffect(() => { setMode(settings.baseMode); setText(settings.customText ?? ""); }, [settings.baseMode, settings.customText, settings.rev]);
  // switching to Custom with no copy yet: start the editor from the current default (the server does the same on save)
  useEffect(() => { if (mode === "custom" && text === "" && current.data) setText(current.data.coreText); }, [mode, text, current.data]);
  const dirty = mode !== settings.baseMode || (mode === "custom" && text !== (settings.customText ?? ""));
  const emptyCustom = mode === "custom" && text.trim() === "";
  const serverMessage = customEmptyMessage(save.error);
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="Base prompt"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && !emptyCustom) save.mutate(basePatch(mode, text));
      }}
    >
      <fieldset className="flex flex-col gap-2">
        <legend className="font-medium">Base prompt</legend>
        <p className="text-sm text-[var(--nx-ink-2)]">The rules every run receives before your instructions. Changes apply from the next run.</p>
        {MODES.map((m) => (
          <label key={m} className="flex items-start gap-2">
            <input type="radio" name={`${id}-mode`} value={m} checked={mode === m} onChange={() => { setMode(m); }} className="mt-1" />
            <span>
              <span className="font-medium">{MODE_LABEL[m].title}</span>
              {m === "default" ? <span className="text-sm text-[var(--nx-ink-2)]"> (version {String(settings.currentDefaultVersion)})</span> : null}
              <span className="block text-sm text-[var(--nx-ink-2)]">{MODE_LABEL[m].hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === "custom" ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-custom`} className="font-medium">Your rules</label>
          <textarea id={`${id}-custom`} className="nx-field min-h-48 p-2 font-mono text-sm" value={text} maxLength={8000} aria-invalid={emptyCustom || serverMessage !== null} aria-describedby={`${id}-custom-help`} onChange={(e) => { setText(e.target.value); }} />
          <span id={`${id}-custom-help`} className="text-sm text-[var(--nx-ink-2)]">Up to 8,000 characters. When the agent has memory, include your own memory rules here.</span>
          {emptyCustom ? <span role="alert" className="text-sm text-[var(--nx-status-danger)]">A Custom base cannot be empty. Choose Off if you want the agent to receive no platform rules.</span> : null}
        </div>
      ) : null}
      {serverMessage && !emptyCustom ? <p role="alert" className="text-sm text-[var(--nx-status-danger)]">{serverMessage}</p> : null}
      {save.isError && serverMessage === null ? <ErrorState error={save.error} title="Could not save the base prompt" /> : null}
      {save.isSuccess && !dirty ? <SuccessState title="Saved. It applies from the next run." /> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" isDisabled={!dirty || save.isPending || emptyCustom}>{save.isPending ? "Saving…" : "Save"}</Button>
        {dirty ? <Button variant="secondary" onPress={() => { setMode(settings.baseMode); setText(settings.customText ?? ""); }}>Discard changes</Button> : null}
      </div>
    </form>
  );
}

/** The platform reminder after a failed or denied last action (FR-048): on by default, one note per run. */
function RemindersSwitch({ settings, agentId }: { settings: AgentPromptSettings; agentId: string }) {
  const save = useSavePromptSettings(agentId);
  return (
    <div className="flex flex-col gap-1">
      <label className="flex items-start gap-3">
        <input type="checkbox" role="switch" className="mt-1" checked={settings.remindersEnabled} disabled={save.isPending} onChange={(e) => { save.mutate({ remindersEnabled: e.target.checked }); }} />
        <span>
          <span className="font-medium">Remind the agent after a failed or denied action</span>
          <span className="block text-sm text-[var(--nx-ink-2)]">When the agent is about to finish right after an action failed or you denied it, the platform adds one short note (once per run) so it tries another way or says the work is not done.</span>
        </span>
      </label>
      {save.isError ? <ErrorState error={save.error} title="Could not change it" /> : null}
    </div>
  );
}

/** The "Prompt" tab of an agent: base mode, the newer-default notice, the preview and the Test (spec 004, US2). */
export function PromptTab({ agentId }: { agentId: string }) {
  const settings = useAgentPromptSettings(agentId);
  const draft = useMemo(() => settings.data, [settings.data]);
  if (settings.isPending) return <LoadingState label="Loading the prompt settings…" />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!draft) return null;
  return (
    <div className="flex flex-col gap-4" data-testid="prompt-tab">
      <NewerDefault settings={draft} agentId={agentId} />
      <Form settings={draft} agentId={agentId} />
      <RemindersSwitch settings={draft} agentId={agentId} />
      <ToolSettings agentId={agentId} tools={draft.tools} />
      <PromptPreviewPanel agentId={agentId} />
      <PromptTestPanel agentId={agentId} hasCustom={draft.customText !== null} />
    </div>
  );
}
