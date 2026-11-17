import { RESOURCE_STATUSES, RESOURCE_TYPES, type ResourceStatus, type ResourceSummary, type ResourceType } from "@nexus/contracts";

export interface ResourceFilterValues {
  readonly status: ResourceStatus | "";
  readonly type: ResourceType | "";
  readonly origin: ResourceSummary["originKind"] | "";
}

export const NO_FILTERS: ResourceFilterValues = { status: "", type: "", origin: "" };

/** Status / type / origin filters for the registry (FR-028): an empty value means "any". */
export function filterResources(items: readonly ResourceSummary[], f: ResourceFilterValues): ResourceSummary[] {
  return items.filter((r) => (f.status === "" || r.status === f.status) && (f.type === "" || r.type === f.type) && (f.origin === "" || r.originKind === f.origin));
}

/** "3 of 7 resources" while filtering, "7 resources" otherwise. */
export function describeFilterResult(shown: number, total: number, f: ResourceFilterValues): string {
  const noun = total === 1 ? "resource" : "resources";
  return f.status === "" && f.type === "" && f.origin === "" ? `${String(total)} ${noun}` : `${String(shown)} of ${String(total)} ${noun}`;
}

const ORIGINS: ReadonlyArray<{ value: ResourceSummary["originKind"]; label: string }> = [
  { value: "environment", label: "Environment" },
  { value: "manual", label: "Manual" },
  { value: "host", label: "This computer" },
  { value: "integration", label: "Integration" },
];

const selectClass = "rounded-[var(--nx-radius-md)] border border-separator bg-background p-2";

export function ResourceFilters({ value, onChange, shown, total }: { value: ResourceFilterValues; onChange: (v: ResourceFilterValues) => void; shown: number; total: number }) {
  return (
    <form className="mb-4 flex flex-wrap items-end gap-3" aria-label="Filter resources" onSubmit={(e) => { e.preventDefault(); }}>
      <label className="flex flex-col gap-1 text-sm">
        Status
        <select className={selectClass} value={value.status} onChange={(e) => { onChange({ ...value, status: e.target.value as ResourceFilterValues["status"] }); }}>
          <option value="">Any status</option>
          {RESOURCE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Type
        <select className={selectClass} value={value.type} onChange={(e) => { onChange({ ...value, type: e.target.value as ResourceFilterValues["type"] }); }}>
          <option value="">Any type</option>
          {RESOURCE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Origin
        <select className={selectClass} value={value.origin} onChange={(e) => { onChange({ ...value, origin: e.target.value as ResourceFilterValues["origin"] }); }}>
          <option value="">Any origin</option>
          {ORIGINS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
      <p role="status" className="pb-2 text-sm text-muted" data-testid="filter-count">{describeFilterResult(shown, total, value)}</p>
    </form>
  );
}
