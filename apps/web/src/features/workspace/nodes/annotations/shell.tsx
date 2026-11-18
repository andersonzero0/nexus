import { NodeResizer, NodeToolbar, Position } from "@xyflow/react";
import type { ReactNode } from "react";
import { DeleteIcon } from "../../../../shared/ui/icons";
import { ANNOTATION_MIN, COLOR_LABEL, annotationLabel } from "../../model/annotations";
import { ANNOTATION_COLORS, type Annotation } from "../../model/arrangement-schema";
import { useAnnotationActions } from "./context";

/**
 * Shared frame of every annotation: the fill from `--nx-annotation-*`, resize handles with the schema minimums when selected, and a small
 * toolbar to change colour or delete. Deleting an annotation changes nothing in the system — it is the person's own drawing.
 */
export function AnnotationShell({ annotation: a, selected, children, resizable = true, className = "" }: { annotation: Annotation; selected: boolean; children: ReactNode; resizable?: boolean; className?: string }) {
  const { update, remove } = useAnnotationActions();
  const min = a.kind === "note" || a.kind === "text" || a.kind === "rect" || a.kind === "group" ? ANNOTATION_MIN[a.kind] : null;
  return (
    <div className={`nx-ann nx-ann-${a.kind} ${className}`} data-testid={`annotation-${a.kind}`} data-id={a.id} data-color={a.color} style={{ ["--nx-ann-fill" as string]: `var(--nx-annotation-${a.color})` }} role="group" aria-label={annotationLabel(a)}>
      {resizable && min && selected ? (
        <NodeResizer
          minWidth={min.w}
          minHeight={a.kind === "text" ? 20 : min.h}
          isVisible
          onResizeEnd={(_e, p) => {
            update(a.id, { x: Math.round(p.x), y: Math.round(p.y), w: Math.round(p.width), ...(a.kind === "text" ? {} : { h: Math.round(p.height) }) });
          }}
        />
      ) : null}
      {selected ? (
        <NodeToolbar position={a.kind === "group" ? Position.Bottom : Position.Top} className="nx-ann-toolbar nodrag nopan">
          <div role="group" aria-label="Colour" className="flex gap-1">
            {ANNOTATION_COLORS.map((c) => (
              <button key={c} type="button" className="nx-ann-swatch" aria-label={`Colour: ${COLOR_LABEL[c]}`} aria-pressed={a.color === c} data-color={c} style={{ background: `var(--nx-annotation-${c})` }} onClick={() => { update(a.id, { color: c }); }} />
            ))}
          </div>
          <button type="button" className="nx-icon-button" aria-label={`Delete ${a.kind}`} onClick={() => { remove(a.id); }}>
            <DeleteIcon size="sm" />
          </button>
        </NodeToolbar>
      ) : null}
      {children}
    </div>
  );
}
