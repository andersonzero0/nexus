import type { NodeProps } from "@xyflow/react";
import { memo } from "react";
import { useAnnotationActions } from "./context";
import type { AnnotationFlowNode } from "./note";
import { AnnotationShell } from "./shell";

function RectView({ data, selected }: NodeProps<AnnotationFlowNode>) {
  const a = data.annotation;
  const { update } = useAnnotationActions();
  if (a.kind !== "rect") return null;
  return (
    <AnnotationShell annotation={a} selected={selected} className={a.style === "dashed" ? "nx-ann-dashed" : ""}>
      {selected ? (
        <button type="button" className="nx-ann-style nodrag nopan" aria-label={`Outline: ${a.style === "solid" ? "make dashed" : "make solid"}`} onClick={() => { update(a.id, { style: a.style === "solid" ? "dashed" : "solid" }); }}>
          {a.style === "solid" ? "Dashed" : "Solid"}
        </button>
      ) : null}
    </AnnotationShell>
  );
}
export const RectNode = memo(RectView);
