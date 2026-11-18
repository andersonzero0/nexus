import { useReactFlow, type NodeProps } from "@xyflow/react";
import { memo, useRef } from "react";
import { ARROW_PAD } from "../../model/annotations";
import { useAnnotationActions } from "./context";
import type { AnnotationFlowNode } from "./note";
import { AnnotationShell } from "./shell";

type End = "start" | "end";

/** A free arrow: ink colour, no label, never confusable with a connection. Each end can be dragged on its own when selected. */
function ArrowView({ data, selected }: NodeProps<AnnotationFlowNode>) {
  const a = data.annotation;
  const { update } = useAnnotationActions();
  const flow = useReactFlow();
  const drag = useRef<{ end: End; startX: number; startY: number; fromX: number; fromY: number } | null>(null);
  if (a.kind !== "arrow") return null;
  const minX = Math.min(a.x, a.x2) - ARROW_PAD;
  const minY = Math.min(a.y, a.y2) - ARROW_PAD;
  const w = Math.abs(a.x2 - a.x) + ARROW_PAD * 2;
  const h = Math.abs(a.y2 - a.y) + ARROW_PAD * 2;
  const p1 = { x: a.x - minX, y: a.y - minY };
  const p2 = { x: a.x2 - minX, y: a.y2 - minY };
  const grab = (end: End) => (e: React.PointerEvent<SVGCircleElement>): void => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { end, startX: e.clientX, startY: e.clientY, fromX: end === "start" ? a.x : a.x2, fromY: end === "start" ? a.y : a.y2 };
  };
  const move = (e: React.PointerEvent<SVGCircleElement>): void => {
    const d = drag.current;
    if (!d) return;
    const zoom = flow.getZoom();
    const x = Math.round(d.fromX + (e.clientX - d.startX) / zoom);
    const y = Math.round(d.fromY + (e.clientY - d.startY) / zoom);
    update(a.id, (d.end === "start" ? { x, y } : { x2: x, y2: y }));
  };
  const id = `arrowhead-${a.id}`;
  return (
    <AnnotationShell annotation={a} selected={selected} resizable={false}>
      <svg width={w} height={h} className="nx-ann-arrow" aria-hidden="true" style={{ overflow: "visible" }}>
        <defs>
          <marker id={id} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="var(--nx-ink-1)" />
          </marker>
        </defs>
        <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="var(--nx-ink-1)" strokeWidth={2.5} strokeLinecap="round" markerEnd={a.head === "end" || a.head === "both" ? `url(#${id})` : undefined} markerStart={a.head === "both" ? `url(#${id})` : undefined} />
        {selected
          ? ([["start", p1], ["end", p2]] as const).map(([end, p]) => (
              <circle key={end} cx={p.x} cy={p.y} r={7} className="nx-ann-handle nodrag nopan" data-end={end} onPointerDown={grab(end)} onPointerMove={move} onPointerUp={() => { drag.current = null; }} />
            ))
          : null}
      </svg>
      {selected ? (
        <div role="group" aria-label="Arrow head" className="nx-ann-sizes nodrag nopan">
          {(["end", "both", "none"] as const).map((hd) => (
            <button key={hd} type="button" aria-pressed={a.head === hd} aria-label={`Arrow head: ${hd}`} onClick={() => { update(a.id, { head: hd }); }}>
              {hd === "end" ? "→" : hd === "both" ? "↔" : "—"}
            </button>
          ))}
        </div>
      ) : null}
    </AnnotationShell>
  );
}
export const ArrowNode = memo(ArrowView);
