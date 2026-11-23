import { Button } from "@heroui/react";
import { MONITORING_QUALITIES, type UserSettings, type UserSettingsPatch } from "@nexus/contracts";
import { useEffect, useId, useState } from "react";
import { ErrorState, LoadingState, SuccessState } from "../../shared/ui/states";
import { useSaveSettings, useSettings } from "./api";

const FIELD = "nx-field px-2 py-1.5";
const QUALITY_LABEL = { low: "Low (saves bandwidth)", balanced: "Balanced", high: "High (sharpest)" } as const;

/** A number that can also be "none": an unchecked box means no limit / keep forever, and disables the input. */
function OptionalNumber({ label, hint, value, onChange, unit, noneLabel, min = 1 }: { label: string; hint: string; value: number | null; onChange: (v: number | null) => void; unit: string; noneLabel?: string; min?: number }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1" role="group" aria-labelledby={`${id}-l`}>
      <span id={`${id}-l`} className="font-medium">{label}</span>
      <span className="text-sm text-[var(--nx-ink-2)]">{hint}</span>
      <div className="flex flex-wrap items-center gap-3">
        {noneLabel ? (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={value === null} onChange={(e) => { onChange(e.target.checked ? null : Math.max(min, 1)); }} />
            {noneLabel}
          </label>
        ) : null}
        <label className="flex items-center gap-2 text-sm">
          <span className="sr-only">{label} in {unit}</span>
          <input type="number" min={min} className={`${FIELD} w-28`} disabled={value === null} value={value ?? ""} onChange={(e) => { const n = Number(e.target.value); onChange(Number.isFinite(n) && e.target.value !== "" ? Math.max(min, Math.floor(n)) : min); }} />
          {unit}
        </label>
      </div>
    </div>
  );
}

function Form({ initial }: { initial: UserSettings }) {
  const [draft, setDraft] = useState<UserSettings>(initial);
  const save = useSaveSettings();
  useEffect(() => { setDraft(initial); }, [initial]);
  const set = <K extends keyof UserSettings>(k: K, v: UserSettings[K]): void => { setDraft((d) => ({ ...d, [k]: v })); };
  const patch: UserSettingsPatch = {};
  // the profile has its own form; the effective zone is read-only
  for (const k of Object.keys(draft).filter((key) => key !== "profile" && key !== "profileTimezoneEffective") as Array<keyof UserSettings>) if (draft[k] !== initial[k]) Object.assign(patch, { [k]: draft[k] });
  const dirty = Object.keys(patch).length > 0;
  return (
    <form
      className="flex flex-col gap-5"
      aria-label="Preferences"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty) save.mutate(patch);
      }}
    >
      <label className="flex flex-col gap-1">
        <span className="font-medium">Live view quality</span>
        <span className="text-sm text-[var(--nx-ink-2)]">How sharp the live desktop stream is. Lower quality uses less bandwidth.</span>
        <select className={`${FIELD} w-60`} value={draft.monitoring_quality} onChange={(e) => { set("monitoring_quality", e.target.value as UserSettings["monitoring_quality"]); }}>
          {MONITORING_QUALITIES.map((q) => (<option key={q} value={q}>{QUALITY_LABEL[q]}</option>))}
        </select>
      </label>
      <OptionalNumber label="Wait for a busy resource" hint="How long a task waits when another task holds the resource it needs, before it fails." value={draft.resource_wait_limit_s} onChange={(v) => { set("resource_wait_limit_s", v); }} unit="seconds" noneLabel="Wait as long as it takes" />
      <OptionalNumber label="Approval expiry" hint="An approval nobody answers is treated as a rejection after this long." value={draft.approval_expiry_s} onChange={(v) => { set("approval_expiry_s", v); }} unit="seconds" noneLabel="Never expire" />

      <fieldset className="flex flex-col gap-4 border-t border-[var(--nx-line)] pt-4">
        <legend className="mb-1 font-semibold">Data retention</legend>
        <label className="flex items-start gap-3">
          <input type="checkbox" role="switch" className="mt-1" checked={draft.model_capture_enabled} onChange={(e) => { set("model_capture_enabled", e.target.checked); }} />
          <span>
            <span className="font-medium">Keep model calls</span>
            <span className="block text-sm text-[var(--nx-ink-2)]">Store the request and response of each model call so you can inspect them later. Secrets are always redacted. Turning this off hides existing captures too.</span>
          </span>
        </label>
        <OptionalNumber label="Keep execution history" hint="Finished executions older than this are deleted automatically. The audit trail is never deleted." value={draft.retention_execution_days} onChange={(v) => { set("retention_execution_days", v); }} unit="days" noneLabel="Keep forever" />
        <OptionalNumber label="Keep screenshots" hint="Screenshots taken after agent actions. They can show sensitive screens, so they expire by default. 0 keeps none." value={draft.retention_visual_days} onChange={(v) => { set("retention_visual_days", v ?? 30); }} unit="days" min={0} />
        <OptionalNumber label="Keep model calls for" hint="How long captured model requests and responses stay available. 0 keeps none." value={draft.retention_model_capture_days} onChange={(v) => { set("retention_model_capture_days", v ?? 30); }} unit="days" min={0} />
      </fieldset>

      {save.isError ? <ErrorState error={save.error} title="Could not save preferences" /> : null}
      {save.isSuccess && !dirty ? <SuccessState title="Preferences saved" /> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" isDisabled={!dirty || save.isPending}>{save.isPending ? "Saving…" : "Save preferences"}</Button>
        {dirty ? <Button variant="secondary" onPress={() => { setDraft(initial); }}>Discard changes</Button> : null}
      </div>
    </form>
  );
}

/** Retention, monitoring quality, resource wait limit, approval expiry and model capture (T224). Stored on the server, so it applies on every device. */
export function Preferences() {
  const settings = useSettings();
  if (settings.isPending) return <LoadingState label="Loading preferences…" />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  return <Form initial={settings.data} />;
}
