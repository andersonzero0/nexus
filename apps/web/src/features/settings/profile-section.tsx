import { Button } from "@heroui/react";
import { isValidTimeZone, PROFILE_UNITS, type OwnerProfile, type OwnerProfilePatch } from "@nexus/contracts";
import { useEffect, useId, useMemo, useState } from "react";
import { ApiError } from "../../shared/api/client";
import { ErrorState, LoadingState, SuccessState } from "../../shared/ui/states";
import { useSaveSettings, useSettings } from "./api";

const FIELD = "nx-field px-2 py-1.5";
const UNIT_LABEL = { metric: "Metric (km, kg, °C)", imperial: "Imperial (mi, lb, °F)" } as const;

export interface ProfileDraft {
  readonly addressAs: string;
  readonly language: string;
  readonly timezone: string;
  readonly units: OwnerProfile["units"];
}

export const draftOf = (p: OwnerProfile): ProfileDraft => ({ addressAs: p.addressAs ?? "", language: p.language ?? "", timezone: p.timezone ?? "", units: p.units });

/** Only what changed: an empty text clears the field (`null`), a missing key keeps the stored value. */
export function buildProfilePatch(initial: OwnerProfile, draft: ProfileDraft): OwnerProfilePatch {
  const patch: { -readonly [K in keyof OwnerProfilePatch]: OwnerProfilePatch[K] } = {};
  const text = (s: string): string | null => (s.trim() === "" ? null : s.trim());
  if (text(draft.addressAs) !== initial.addressAs) patch.addressAs = text(draft.addressAs);
  if (text(draft.language) !== initial.language) patch.language = text(draft.language);
  if (text(draft.timezone) !== initial.timezone) patch.timezone = text(draft.timezone);
  if (draft.units !== initial.units) patch.units = draft.units;
  return patch;
}

/** Client-side checks that mirror the contract (the server stays the authority and its messages are shown too). */
export function validateProfileDraft(d: ProfileDraft): Partial<Record<"addressAs" | "language" | "timezone", string>> {
  const errors: Partial<Record<"addressAs" | "language" | "timezone", string>> = {};
  if (d.addressAs.trim().length > 80) errors.addressAs = "Use at most 80 characters.";
  if (d.language.trim().length > 40) errors.language = "Use at most 40 characters.";
  if (d.timezone.trim() !== "" && !isValidTimeZone(d.timezone.trim())) errors.timezone = "Pick an IANA time zone such as America/Sao_Paulo.";
  return errors;
}

const supportedZones = (): string[] => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return [];
  }
};

function ClearButton({ label, onClear, disabled }: { label: string; onClear: () => void; disabled: boolean }) {
  return (
    <Button size="sm" variant="secondary" isDisabled={disabled} onPress={onClear} aria-label={`Clear ${label}`}>
      Clear
    </Button>
  );
}

function ProfileForm({ initial, effectiveZone }: { initial: OwnerProfile; effectiveZone: string }) {
  const id = useId();
  const [draft, setDraft] = useState<ProfileDraft>(draftOf(initial));
  const save = useSaveSettings();
  useEffect(() => { setDraft(draftOf(initial)); }, [initial]);
  const zones = useMemo(supportedZones, []);
  const patch = buildProfilePatch(initial, draft);
  const dirty = Object.keys(patch).length > 0;
  const local = validateProfileDraft(draft);
  const server = save.error instanceof ApiError ? save.error.issues : [];
  const serverFor = (field: string): string | undefined => server.find((i) => i.path.join(".") === `profile.${field}`)?.message;
  const set = <K extends keyof ProfileDraft>(k: K, v: ProfileDraft[K]): void => { setDraft((d) => ({ ...d, [k]: v })); };
  const err = (field: "addressAs" | "language" | "timezone"): string | undefined => local[field] ?? serverFor(field);

  return (
    <form
      className="flex flex-col gap-4"
      aria-label="Your profile"
      onSubmit={(e) => {
        e.preventDefault();
        if (dirty && Object.keys(local).length === 0) save.mutate({ profile: patch });
      }}
    >
      <p className="text-sm text-[var(--nx-ink-2)]">Agents use this to address you, answer in your language and know today's date where you are. Everything here is optional.</p>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-address`} className="font-medium">Address me as</label>
        <div className="flex flex-wrap items-center gap-2">
          <input id={`${id}-address`} className={`${FIELD} w-60`} maxLength={200} value={draft.addressAs} aria-invalid={err("addressAs") !== undefined} aria-describedby={err("addressAs") ? `${id}-address-err` : undefined} onChange={(e) => { set("addressAs", e.target.value); }} />
          <ClearButton label="address" disabled={draft.addressAs === ""} onClear={() => { set("addressAs", ""); }} />
        </div>
        {err("addressAs") ? <span id={`${id}-address-err`} role="alert" className="text-sm text-[var(--nx-status-danger)]">{err("addressAs")}</span> : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-language`} className="font-medium">Preferred language</label>
        <div className="flex flex-wrap items-center gap-2">
          <input id={`${id}-language`} className={`${FIELD} w-60`} placeholder="e.g. Portuguese (Brazil)" value={draft.language} aria-invalid={err("language") !== undefined} aria-describedby={err("language") ? `${id}-language-err` : undefined} onChange={(e) => { set("language", e.target.value); }} />
          <ClearButton label="language" disabled={draft.language === ""} onClear={() => { set("language", ""); }} />
        </div>
        {err("language") ? <span id={`${id}-language-err`} role="alert" className="text-sm text-[var(--nx-status-danger)]">{err("language")}</span> : null}
      </div>

      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-timezone`} className="font-medium">Time zone</label>
        <span className="text-sm text-[var(--nx-ink-2)]">Empty uses this computer's zone ({effectiveZone}).</span>
        <div className="flex flex-wrap items-center gap-2">
          <input id={`${id}-timezone`} list={`${id}-zones`} className={`${FIELD} w-72`} placeholder={effectiveZone} value={draft.timezone} aria-invalid={err("timezone") !== undefined} aria-describedby={err("timezone") ? `${id}-timezone-err` : undefined} onChange={(e) => { set("timezone", e.target.value); }} />
          <datalist id={`${id}-zones`}>{zones.map((z) => (<option key={z} value={z} />))}</datalist>
          <ClearButton label="time zone" disabled={draft.timezone === ""} onClear={() => { set("timezone", ""); }} />
        </div>
        {err("timezone") ? <span id={`${id}-timezone-err`} role="alert" className="text-sm text-[var(--nx-status-danger)]">{err("timezone")}</span> : null}
      </div>

      <fieldset className="flex flex-col gap-1">
        <legend className="font-medium">Units</legend>
        <div className="flex flex-wrap items-center gap-4">
          {PROFILE_UNITS.map((u) => (
            <label key={u} className="flex items-center gap-2 text-sm">
              <input type="radio" name={`${id}-units`} value={u} checked={draft.units === u} onChange={() => { set("units", u); }} />
              {UNIT_LABEL[u]}
            </label>
          ))}
          <ClearButton label="units" disabled={draft.units === null} onClear={() => { set("units", null); }} />
        </div>
      </fieldset>

      {save.isError && server.length === 0 ? <ErrorState error={save.error} title="Could not save your profile" /> : null}
      {save.isSuccess && !dirty ? <SuccessState title="Profile saved" /> : null}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" isDisabled={!dirty || save.isPending || Object.keys(local).length > 0}>{save.isPending ? "Saving…" : "Save profile"}</Button>
        {dirty ? <Button variant="secondary" onPress={() => { setDraft(draftOf(initial)); }}>Discard changes</Button> : null}
      </div>
    </form>
  );
}

/** The owner profile (spec 004, FR-013): feeds the first lines every agent receives. Stored on the server, so it applies on every device. */
export function ProfileSection() {
  const settings = useSettings();
  if (settings.isPending) return <LoadingState label="Loading your profile…" />;
  if (settings.isError) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  return <ProfileForm initial={settings.data.profile} effectiveZone={settings.data.profileTimezoneEffective} />;
}
