import type { NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useAnnotationActions } from "./context";
import { EditableText } from "./editable-text";
import type { AnnotationFlowNode } from "./note";
import { AnnotationShell } from "./shell";

const SIZE_CLASS = { s: "nx-ann-s", m: "nx-ann-m", l: "nx-ann-l" } as const;

function TextView({ data, selected }: NodeProps<AnnotationFlowNode>) {
  const a = data.annotation;
  const { update } = useAnnotationActions();
  if (a.kind !== "text") return null;
  return (
    <AnnotationShell annotation={a} selected={selected} className={SIZE_CLASS[a.size]}>
      <EditableText id={a.id} value={a.text} maxLength={1000} label="Label text" onCommit={(text) => { update(a.id, { text }); }} />
      {selected ? (
        <div role="group" aria-label="Text size" className="nx-ann-sizes nodrag nopan">
          {(["s", "m", "l"] as const).map((s) => (
            <button key={s} type="button" aria-pressed={a.size === s} aria-label={`Text size ${s.toUpperCase()}`} onClick={() => { update(a.id, { size: s }); }}>
              {s.toUpperCase()}
            </button>
          ))}
        </div>
      ) : null}
    </AnnotationShell>
  );
}
export const TextNode = memo(TextView);
