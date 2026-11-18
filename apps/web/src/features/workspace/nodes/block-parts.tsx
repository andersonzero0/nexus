import type { ReactNode } from "react";

/** Shared look of every block: hairline card, display-face title. Tokens only. */
export function BlockCard({ testId, id, kind, selected, children }: { testId: string; id: string; kind: string; selected: boolean; children: ReactNode }) {
  return (
    <div className="nx-block" data-testid={testId} data-id={id} data-kind={kind} data-selected={selected ? "true" : undefined}>
      {children}
    </div>
  );
}

export function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="nx-block-fact">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}
