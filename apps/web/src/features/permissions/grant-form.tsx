import type { ResourceType } from "@nexus/contracts";
import { useMemo } from "react";
import { Chip } from "../../shared/ui/dialog";
import { approvalsAvailable, capabilityRows, restrictionFieldsFor, type RestrictionForm } from "./grant-model";

const inputCls = "nx-field px-2 py-1 text-sm";

export interface GrantFieldsProps {
  /** Type of the resource and the capabilities it exposes decide which rows and limits make sense. */
  readonly type: ResourceType;
  readonly exposed: readonly string[];
  readonly caps: ReadonlySet<string>;
  readonly onToggle: (key: string) => void;
  readonly form: RestrictionForm;
  readonly onForm: (next: RestrictionForm) => void;
}

/**
 * The two fieldsets of every grant UI — "What can the agent do with it?" and "Limits (optional)". Used by the Grant dialog and by the
 * canvas connect/connection panels, so `grant-model.ts` stays the one rule source (capability rows, restriction fields, approval markers).
 */
export function GrantFields({ type, exposed, caps, onToggle, form, onForm: setForm }: GrantFieldsProps) {
  const rows = useMemo(() => capabilityRows(type, exposed), [type, exposed]);
  const fields = restrictionFieldsFor(type);
  return (
    <>
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">What can the agent do with it?</legend>
          <p className="text-xs text-[var(--nx-ink-2)]">Nothing is allowed unless you tick it. You can change or revoke this at any time; running tasks follow the change on their next action.</p>
          {rows.map((r) => (
            <label key={r.key} className="flex flex-wrap items-center gap-2 py-1 text-sm" data-capability={r.key}>
              <input type="checkbox" checked={caps.has(r.key)} onChange={() => { onToggle(r.key); }} />
              <span>{r.label}</span>
              <span className="[font-family:var(--nx-font-mono)] text-xs text-[var(--nx-ink-2)]">{r.key}</span>
              <Chip tone={r.access === "write" ? "warning" : "neutral"}>{r.access === "write" ? "Changes things" : "Read only"}</Chip>
              {r.sensitivity === "high" ? <Chip tone="danger">High sensitivity</Chip> : r.sensitivity === "medium" ? <Chip tone="warning">Medium sensitivity</Chip> : null}
              {r.asksApproval ? <Chip tone="warning">{approvalsAvailable() ? "Asks for your approval" : "Needs approval (not available: refused)"}</Chip> : null}
            </label>
          ))}
          {rows.length === 0 ? <p className="text-sm text-[var(--nx-ink-2)]">This resource exposes nothing that can be granted yet.</p> : null}
        </fieldset>

        {fields.length > 0 ? (
          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-sm font-medium">Limits (optional)</legend>
            {fields.includes("urlAllow") ? (
              <label className="flex flex-col gap-1 text-sm">
                Only these sites <span className="text-xs text-[var(--nx-ink-2)]">One per line: example.com, *.example.com. Empty = any public site.</span>
                <textarea rows={2} className={inputCls} value={form.urlAllow} onChange={(e) => { setForm({ ...form, urlAllow: e.target.value }); }} />
              </label>
            ) : null}
            {fields.includes("urlDeny") ? (
              <label className="flex flex-col gap-1 text-sm">
                Never these sites <span className="text-xs text-[var(--nx-ink-2)]">Wins over “only these sites”.</span>
                <textarea rows={2} className={inputCls} value={form.urlDeny} onChange={(e) => { setForm({ ...form, urlDeny: e.target.value }); }} />
              </label>
            ) : null}
            {fields.includes("allowInternal") ? (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={form.allowInternal} onChange={(e) => { setForm({ ...form, allowInternal: e.target.checked }); }} />
                <span>Allow addresses inside my network (localhost, 192.168.x.x…). Leave off unless you need it.</span>
              </label>
            ) : null}
            {fields.includes("paths") ? (
              <label className="flex flex-col gap-1 text-sm">
                Only these folders <span className="text-xs text-[var(--nx-ink-2)]">One per line, relative to the root (docs, src/app). Empty = the whole root.</span>
                <textarea rows={2} className={inputCls} value={form.paths} onChange={(e) => { setForm({ ...form, paths: e.target.value }); }} />
              </label>
            ) : null}
            {fields.includes("commands") ? (
              <label className="flex flex-col gap-1 text-sm">
                Only these commands <span className="text-xs text-[var(--nx-ink-2)]">One per line: <code>git</code> or <code>git :: status|log</code> (arguments pattern). Empty = any allowed command.</span>
                <textarea rows={3} className={inputCls} value={form.commands} onChange={(e) => { setForm({ ...form, commands: e.target.value }); }} />
              </label>
            ) : null}
          </fieldset>
        ) : null}
    </>
  );
}
