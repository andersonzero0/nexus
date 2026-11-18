import type { NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useAnnotationActions } from "./context";
import { EditableText } from "./editable-text";
import type { AnnotationFlowNode } from "./note";
import { AnnotationShell } from "./shell";

/** A labelled area. What lies inside it when it is dragged moves with it; membership is never stored (FR-038). */
function GroupView({ data, selected }: NodeProps<AnnotationFlowNode>) {
  const a = data.annotation;
  const { update } = useAnnotationActions();
  if (a.kind !== "group") return null;
  return (
    <AnnotationShell annotation={a} selected={selected}>
      <EditableText id={a.id} value={a.label} maxLength={80} label="Group label" className="nx-ann-group-label" placeholder="Name this group" onCommit={(label) => { update(a.id, { label }); }} />
    </AnnotationShell>
  );
}
export const GroupNode = memo(GroupView);
