import { useState } from "react";
import type { ResourceType } from "@nexus/contracts";
import { GrantFields } from "../../permissions/grant-form";
import { capabilityRows, emptyRestrictionForm, type RestrictionForm } from "../../permissions/grant-model";
import { sectionLabel } from "../model/bundles";

export interface SectionState {
  readonly resourceId: string;
  readonly resourceName: string;
  readonly type: ResourceType;
  readonly exposed: readonly string[];
  /** Why this resource cannot be granted right now (pre-check refusal); the section is shown but disabled. */
  readonly refusal?: string | undefined;
  readonly caps: ReadonlySet<string>;
  readonly form: RestrictionForm;
}

/** Read-only capabilities pre-selected; anything that changes things is left for the person to tick. */
export function defaultCaps(type: ResourceType, exposed: readonly string[]): Set<string> {
  return new Set(capabilityRows(type, exposed).filter((r) => r.access === "read").map((r) => r.key));
}
export const initialSection = (s: Omit<SectionState, "caps" | "form">): SectionState => ({ ...s, caps: defaultCaps(s.type, s.exposed), form: emptyRestrictionForm() });

/**
 * One collapsed-but-summarised section per resource of a machine ("Screen — 1 of 2 chosen"). A drop on a port opens that section.
 * Sections the pre-check refuses are listed disabled with the reason; the server still has the last word.
 */
export function MachineSections({ sections, focusResourceId, onChange }: { sections: readonly SectionState[]; focusResourceId?: string | undefined; onChange: (next: SectionState) => void }) {
  return (
    <div className="flex flex-col gap-2" data-testid="machine-sections">
      {sections.map((s) => (
        <Section key={s.resourceId} section={s} defaultOpen={s.resourceId === focusResourceId} onChange={onChange} />
      ))}
    </div>
  );
}

function Section({ section: s, defaultOpen, onChange }: { section: SectionState; defaultOpen: boolean; onChange: (next: SectionState) => void }) {
  const [open, setOpen] = useState(defaultOpen);
  const total = capabilityRows(s.type, s.exposed).length;
  return (
    <details className="nx-card p-2" open={open && !s.refusal} onToggle={(e) => { setOpen((e.target as HTMLDetailsElement).open); }} data-testid="machine-section" data-resource={s.resourceId}>
      <summary className="flex cursor-pointer items-center justify-between gap-2 text-sm font-medium">
        <span>
          {sectionLabel(s.type)} <span className="font-normal text-[var(--nx-ink-2)]">· {s.resourceName}</span>
        </span>
        <span className="text-xs font-normal text-[var(--nx-ink-2)]">{s.refusal ? "not available" : `${String(s.caps.size)} of ${String(total)} chosen`}</span>
      </summary>
      {s.refusal ? (
        <p className="mt-2 text-sm text-[var(--nx-status-attention-ink)]">{s.refusal}</p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <GrantFields
            type={s.type}
            exposed={s.exposed}
            caps={s.caps}
            onToggle={(key) => {
              const next = new Set(s.caps);
              if (next.has(key)) next.delete(key);
              else next.add(key);
              onChange({ ...s, caps: next });
            }}
            form={s.form}
            onForm={(form) => {
              onChange({ ...s, form });
            }}
          />
        </div>
      )}
    </details>
  );
}
