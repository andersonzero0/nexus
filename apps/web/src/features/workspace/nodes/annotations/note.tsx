import type { Node, NodeProps } from "@xyflow/react";
import { memo } from "react";
import type { Annotation } from "../../model/arrangement-schema";
import { useAnnotationActions } from "./context";
import { EditableText } from "./editable-text";
import { AnnotationShell } from "./shell";

export type AnnotationNodeData = { annotation: Annotation } & Record<string, unknown>;
export type AnnotationFlowNode = Node<AnnotationNodeData, "note" | "text" | "rect" | "arrow" | "group">;

function NoteView({ data, selected }: NodeProps<AnnotationFlowNode>) {
  const a = data.annotation;
  const { update } = useAnnotationActions();
  if (a.kind !== "note") return null;
  return (
    <AnnotationShell annotation={a} selected={selected}>
      <EditableText id={a.id} value={a.text} maxLength={4000} label="Note text" onCommit={(text) => { update(a.id, { text }); }} />
    </AnnotationShell>
  );
}
export const NoteNode = memo(NoteView);
