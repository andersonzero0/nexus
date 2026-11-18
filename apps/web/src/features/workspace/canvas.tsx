import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, applyNodeChanges, useReactFlow, useStore, type AriaLabelConfig, type FinalConnectionState, type Node, type Connection as FlowConnection, type EdgeTypes, type NodeChange, type NodeTypes, type OnSelectionChangeParams } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./canvas.css";
import { useArrangement, workspaceStore } from "./data/arrangement";
import { readSelection, writeSelection } from "./data/selection";
import { autoLayout, type Box } from "./model/layout";
import { columnX, estimateSize, findFreeSlot } from "./model/placement";
import type { Block } from "./model/types";
import { matchShortcut } from "./keymap";
import { useAnnounce } from "../../shared/a11y/announcer";
import { isDeletable } from "./nodes/block-menu";
import { ConnectionEdgeComponent, type ConnectionEdge } from "./edges/connection-edge";
import type { Connection } from "./model/bundles";
import { AgentNodeComponent } from "./nodes/agent-node";
import { EnvironmentNodeComponent } from "./nodes/environment-node";
import { ResourceNodeComponent } from "./nodes/resource-node";
import { AnnotationActionsContext, type AnnotationActions } from "./nodes/annotations/context";
import { ArrowNode } from "./nodes/annotations/arrow";
import { GroupNode } from "./nodes/annotations/group";
import { NoteNode } from "./nodes/annotations/note";
import { RectNode } from "./nodes/annotations/rect";
import { TextNode } from "./nodes/annotations/text";
import { annotationBox, annotationLabel, createAnnotation, moveAnnotation, removeAnnotation, updateAnnotation, isAnnotationKind, type AnnotationKind } from "./model/annotations";
import type { Annotation } from "./model/arrangement-schema";
import { memberPositions, startGroupDrag, type GroupDrag, type Item } from "./model/groups";

export interface CanvasProps {
  readonly blocks: readonly Block[];
  readonly allFetched: boolean;
  /** Double-click on empty canvas or the toolbar "New…": where the create menu opens and where the block will be placed. */
  readonly onRequestCreate?: (spot: { screen: { x: number; y: number }; flow: { x: number; y: number }; kind?: "agent" | "environment" | "resource" | "models" }) => void;
  readonly connections?: readonly Connection[];
  /** A line was drawn from an agent to a machine, a port or a resource: opens the connect panel (nothing is created yet). */
  readonly onConnectRequest?: (draft: { agentId: string; targetKey: string; focusResourceId?: string | undefined }) => void;
  readonly onOpenConnection?: (key: string, opts?: { focusRemove?: boolean }) => void;
  /** Double-click on a block, or `O` on a focused block: open its side panel (the canvas stays where it is). */
  readonly onOpenBlock?: (key: string) => void;
  /** `Delete` / `Backspace` on a focused block: open its existing delete confirmation (nothing is removed by the key itself). */
  readonly onDeleteBlock?: (key: string) => void;
  /** `A` on a block that has an approval waiting: open its approval card. */
  readonly onOpenApprovals?: (key: string) => void;
  /** An agent's line was dropped on empty space: the page opens the create menu filtered to compatible kinds (FR-050). */
  readonly onConnectToEmpty?: (drop: { agentId: string; screen: { x: number; y: number }; flow: { x: number; y: number } }) => void;
  /** Keyboard `C`: "Connect to…" for the focused agent block, machine block or port. */
  readonly onKeyboardConnect?: (source: { kind: "agent"; agentId: string } | { kind: "target"; targetKey: string; focusResourceId?: string | undefined }) => void;
  /** Lines cannot be drawn or edited while the workspace is out of date. */
  readonly connectionsDisabled?: boolean;
  readonly children?: ReactNode;
}

const edgeTypes: EdgeTypes = { connection: ConnectionEdgeComponent };
const nodeTypes: NodeTypes = { agent: AgentNodeComponent, environment: EnvironmentNodeComponent, resource: ResourceNodeComponent, note: NoteNode, text: TextNode, rect: RectNode, arrow: ArrowNode, group: GroupNode };

const COLUMN = { agent: 0, other: 520 } as const;
const HELP_ID = "workspace-canvas-help";
/**
 * Up to this many items everything stays mounted: zooming or panning then never mounts a burst of blocks (each with its own hooks), which is
 * what made a zoom-out cost 200+ ms at 100 blocks. Above it, only what is in view is rendered.
 */
const CULL_ABOVE = 150;

/** Plain-language labels for React Flow's built-in controls and keyboard hints (FR-025). */
const ARIA_LABELS: Partial<AriaLabelConfig> = {
  "node.a11yDescription.default": "Press Enter or Space to select this block. Use the arrow keys to move it. Press Escape to deselect.",
  "node.a11yDescription.keyboardDisabled": "Press Enter or Space to select this block.",
  "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }) => `Block moved ${direction}. Now at ${String(Math.round(x))}, ${String(Math.round(y))}.`,
  "edge.a11yDescription.default": "Press Enter to open this connection.",
  "controls.ariaLabel": "Canvas view controls",
  "controls.zoomIn.ariaLabel": "Zoom in",
  "controls.zoomOut.ariaLabel": "Zoom out",
  "controls.fitView.ariaLabel": "Fit everything in view",
  "controls.interactive.ariaLabel": "Lock or unlock moving blocks",
  "minimap.ariaLabel": "Overview map of the workspace",
  "handle.ariaLabel": "Connection point",
};

/** Blocks with an approval waiting are raised above their neighbours so the pin is never covered (FR-023). */
const hasPin = (b: Block): boolean => (b.kind === "environment" ? b.ports.some((p) => (p.pin?.count ?? 0) > 0) : (b.pin?.count ?? 0) > 0);

function nodeFor(b: Block, pos: { x: number; y: number }): Node {
  return { id: b.key, type: b.kind, position: pos, data: { block: b }, ariaLabel: b.a11yLabel, ariaRole: "group", deletable: false, ...(hasPin(b) ? { zIndex: 1000 } : {}) };
}

/**
 * An annotation as a canvas node. Annotations sit on a layer below the lines and the blocks (negative z), a group below the other
 * annotations, so a note can never cover a block, a port, a line or a pin (FR-039, contracts/canvas-interactions.md §6).
 */
function annotationNode(a: Annotation): Node {
  const box = annotationBox(a);
  return {
    id: a.id,
    type: a.kind,
    position: { x: box.x, y: box.y },
    data: { annotation: a },
    ariaLabel: annotationLabel(a),
    ariaRole: "group",
    deletable: false,
    zIndex: a.kind === "group" ? -2000 : -1000 + Math.min(a.z, 900),
    style: { width: box.w, ...(a.kind === "text" ? {} : { height: box.h }) },
    className: `nx-annotation-node nx-annotation-${a.kind}`,
  };
}

/** Places blocks that have no stored position: the first open lays everything out; later arrivals take a free slot. */
function usePlacement(blocks: readonly Block[], allFetched: boolean): void {
  const arrangement = useArrangement();
  useEffect(() => {
    if (!allFetched || blocks.length === 0) return;
    const store = workspaceStore();
    const missing = blocks.filter((b) => !arrangement.blocks[b.key]);
    if (missing.length === 0) return;
    const known = Object.keys(arrangement.blocks).length;
    if (known === 0 && !store.hasStored) {
      store.setBlockPositions(autoLayout(blocks.map((b) => ({ key: b.key, size: estimateSize(b), column: b.kind === "agent" ? 0 : 1 }))));
      return;
    }
    const placedBlocks = blocks.filter((b) => arrangement.blocks[b.key]);
    const boxOf = (b: Block): Box => ({ ...(arrangement.blocks[b.key] as { x: number; y: number }), ...estimateSize(b) });
    const agentBoxes = placedBlocks.filter((b) => b.kind === "agent").map(boxOf);
    const otherBoxes = placedBlocks.filter((b) => b.kind !== "agent").map(boxOf);
    const boxes: Box[] = [...agentBoxes, ...otherBoxes];
    const placed: Record<string, { x: number; y: number }> = {};
    for (const b of missing) {
      const size = estimateSize(b);
      const isAgent = b.kind === "agent";
      const preferred = { x: columnX(isAgent ? agentBoxes : otherBoxes, isAgent ? COLUMN.agent : COLUMN.other), y: 0 };
      const at = findFreeSlot(boxes, size, preferred);
      placed[b.key] = at;
      const box = { ...at, ...size };
      boxes.push(box);
      (isAgent ? agentBoxes : otherBoxes).push(box);
    }
    store.setBlockPositions(placed);
  }, [blocks, allFetched, arrangement.blocks]);
}

/** Keeps stored positions honest: a position is dropped only after its entity was absent in two consecutive successful fetches. */
function useReconcile(blocks: readonly Block[], allFetched: boolean): void {
  useEffect(() => {
    if (!allFetched) return;
    workspaceStore().reconcile(new Set(blocks.map((b) => b.key)), true);
  }, [blocks, allFetched]);
}

function CanvasInner({ blocks, allFetched, onRequestCreate, connections = [], onConnectRequest, onOpenConnection, onOpenBlock, onOpenApprovals, onDeleteBlock, onConnectToEmpty, onKeyboardConnect, connectionsDisabled = false, children }: CanvasProps) {
  const arrangement = useArrangement();
  const lowZoom = useStore((s) => s.transform[2] < 0.4);
  const { polite } = useAnnounce();
  const flow = useReactFlow();
  usePlacement(blocks, allFetched);
  useReconcile(blocks, allFetched);

  const initialViewport = useRef(arrangement.viewport);
  const restored = useRef(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<string | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);
  const [editingId, setEditing] = useState<string | null>(null);
  const groupDrag = useRef<GroupDrag | null>(null);

  // annotations are the person's own, kept in the browser: changing or deleting one never touches the system
  const annotationActions = useMemo<AnnotationActions>(
    () => ({
      update: (id, patch) => { workspaceStore().setAnnotations(updateAnnotation(workspaceStore().getSnapshot().annotations, id, patch)); },
      remove: (id) => { workspaceStore().setAnnotations(removeAnnotation(workspaceStore().getSnapshot().annotations, id)); },
      editingId,
      setEditing,
    }),
    [editingId],
  );

  // desired nodes = derived blocks at their stored positions; local state only adds drag/selection transients
  // A node object is reused while its block and position are unchanged, so moving ONE block does not rebuild (and re-render) the other 99.
  const nodeCache = useRef(new Map<string, { block: Block; x: number; y: number; node: Node }>());
  const desired = useMemo(() => {
    const cache = nodeCache.current;
    const blockNodes = blocks.flatMap((b) => {
      const at = arrangement.blocks[b.key];
      if (!at) return [];
      const hit = cache.get(b.key);
      if (hit && hit.block === b && hit.x === at.x && hit.y === at.y) return [hit.node];
      const node = nodeFor(b, at);
      cache.set(b.key, { block: b, x: at.x, y: at.y, node });
      return [node];
    });
    const notes = arrangement.annotationsHidden ? [] : arrangement.annotations.map(annotationNode);
    return [...notes, ...blockNodes];
  }, [blocks, arrangement.blocks, arrangement.annotations, arrangement.annotationsHidden]);
  useEffect(() => {
    // read outside the updater: React may run an updater twice, and the restore must happen exactly once
    let selection: Set<string> | null = null;
    if (!restored.current && desired.length > 0) {
      restored.current = true;
      selection = new Set(readSelection((k) => desired.some((d) => d.id === k)).selected);
    }
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n] as const));
      return desired.map((d) => {
        const old = byId.get(d.id);
        const selected = selection ? selection.has(d.id) : old?.selected;
        return { ...d, className: [d.className, highlightRef.current === d.id ? "nx-highlight" : ""].filter(Boolean).join(" "), ...(old?.dragging ? { position: old.position, dragging: true } : {}), ...(selected !== undefined ? { selected } : {}) };
      });
    });
  }, [desired]);

  // lines are drawn only from server data (grants), never from local state
  // from the desired nodes, NOT the live `nodes` state: that changes on every drag frame and would rebuild all 200 edges each time
  const idsKey = desired.map((n) => n.id).join("|");
  const nodeIds = useMemo(() => new Set(desired.map((n) => n.id)), [idsKey]);
  const edges = useMemo<ConnectionEdge[]>(
    () =>
      connections
        .filter((c) => nodeIds.has(c.sourceKey) && nodeIds.has(c.targetKey))
        .map((c) => ({
          id: c.key,
          type: "connection" as const,
          source: c.sourceKey,
          sourceHandle: "agent",
          target: c.targetKey,
          targetHandle: c.target.kind === "environment" ? "machine" : `res:${c.target.resourceId}`,
          data: { connection: c, ...(onOpenConnection ? { onOpen: (key: string) => { onOpenConnection(key); } } : {}) },
          ariaLabel: c.a11yLabel,
          deletable: false,
          selectable: true,
        })),
    [connections, nodeIds, onOpenConnection],
  );

  const isValidConnection = useCallback(
    (c: FlowConnection | { source: string; target: string }): boolean => !connectionsDisabled && c.source.startsWith("agent:") && (c.target.startsWith("env:") || c.target.startsWith("res:")),
    [connectionsDisabled],
  );
  const onConnect = useCallback(
    (c: FlowConnection) => {
      if (!isValidConnection(c)) return;
      const handle = c.targetHandle ?? "";
      onConnectRequest?.({ agentId: c.source.slice("agent:".length), targetKey: c.target, focusResourceId: c.target.startsWith("env:") && handle.startsWith("res:") ? handle.slice("res:".length) : undefined });
    },
    [isValidConnection, onConnectRequest],
  );

  const onConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
      if (state.isValid || connectionsDisabled || !onConnectToEmpty) return;
      const from = state.fromNode?.id ?? "";
      if (!from.startsWith("agent:") || state.toNode) return;
      if (!(event.target as HTMLElement | null)?.classList.contains("react-flow__pane")) return;
      const point = "changedTouches" in event ? event.changedTouches[0] : event;
      if (!point) return;
      const screen = { x: point.clientX, y: point.clientY };
      onConnectToEmpty({ agentId: from.slice("agent:".length), screen, flow: flow.screenToFlowPosition(screen) });
    },
    [connectionsDisabled, onConnectToEmpty, flow],
  );

  /** The create menu (or a quick form, when `kind` is given) at the middle of the visible canvas. */
  const requestCenter = useCallback(
    (kind?: "agent" | "environment" | "resource" | "models") => {
      const rect = wrapper.current?.getBoundingClientRect();
      if (!rect || !onRequestCreate) return;
      const screen = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      onRequestCreate({ screen, flow: flow.screenToFlowPosition(screen), ...(kind ? { kind } : {}) });
    },
    [flow, onRequestCreate],
  );

  /** Arrow keys move the focused block 10 px (Shift: 50 px) and say where it is now; the move is saved like a drag (FR-025). */
  const onKeyDownCapture = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!delta || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable='true'], [role='dialog'], .nx-port")) return;
    const nodeEl = t.closest<HTMLElement>(".react-flow__node");
    const key = nodeEl?.dataset["id"];
    const at = key ? arrangement.blocks[key] : undefined;
    const note = key ? arrangement.annotations.find((a) => a.id === key) : undefined;
    if (!key || nodeEl !== t || (!at && !note)) return;
    e.preventDefault();
    e.stopPropagation(); // React Flow's own arrow handling moves 5 px; the contract is 10 / 50
    const step = e.shiftKey ? 50 : 10;
    if (note) {
      const to = moveAnnotation(note, (delta[0] ?? 0) * step, (delta[1] ?? 0) * step);
      workspaceStore().setAnnotations(updateAnnotation(arrangement.annotations, note.id, to));
      polite(`${annotationLabel(note)} moved ${e.key.replace("Arrow", "").toLowerCase()}. Now at ${String(to.x)}, ${String(to.y)}.`);
      return;
    }
    if (!at) return;
    const next = { x: Math.round(at.x + (delta[0] ?? 0) * step), y: Math.round(at.y + (delta[1] ?? 0) * step) };
    workspaceStore().setBlockPosition(key, next);
    const name = blocks.find((b) => b.key === key)?.name ?? "Block";
    polite(`${name} moved ${e.key.replace("Arrow", "").toLowerCase()}. Now at ${String(next.x)}, ${String(next.y)}.`);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const edgeEl = t.closest<HTMLElement>("[data-connection]") ?? t.closest<HTMLElement>(".react-flow__edge");
    const edgeKey = edgeEl?.dataset["connection"] ?? edgeEl?.dataset["id"];
    if (edgeKey && (e.key === "Delete" || e.key === "Backspace")) {
      e.preventDefault();
      if (!connectionsDisabled) onOpenConnection?.(edgeKey, { focusRemove: true });
      return;
    }
    const annotationEl = t.closest<HTMLElement>(".react-flow__node.nx-annotation-node");
    const annotationId = annotationEl && annotationEl === t ? annotationEl.dataset["id"] : undefined;
    if (annotationId) {
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        annotationActions.remove(annotationId);
        polite("Annotation deleted");
        return;
      }
      const target = arrangement.annotations.find((a) => a.id === annotationId);
      if (e.key === "Enter" && target && (target.kind === "note" || target.kind === "text" || target.kind === "group")) {
        e.preventDefault();
        setEditing(annotationId);
        return;
      }
    }
    if ((e.key === "Delete" || e.key === "Backspace") && !edgeKey) {
      const nodeEl = t.closest<HTMLElement>(".react-flow__node");
      const block = nodeEl && nodeEl === t ? blocks.find((b) => b.key === nodeEl.dataset["id"]) : undefined;
      if (block && isDeletable(block)) {
        e.preventDefault();
        onDeleteBlock?.(block.key);
      }
      return;
    }
    if (edgeKey && e.key === "Enter" && !t.closest("[data-connection]")) {
      e.preventDefault();
      onOpenConnection?.(edgeKey);
      return;
    }
    const shortcut = matchShortcut({ key: e.key, code: e.code, shiftKey: e.shiftKey, ctrlKey: false, altKey: false, metaKey: false }, { inEditable: false });
    if (shortcut === "approval") {
      const id = t.closest<HTMLElement>(".react-flow__node")?.dataset["id"];
      const block = id ? blocks.find((b) => b.key === id) : undefined;
      if (id && block && hasPin(block) && onOpenApprovals) {
        e.preventDefault();
        onOpenApprovals(id);
      }
      return;
    }
    if (shortcut === "open") {
      const id = t.closest<HTMLElement>(".react-flow__node")?.dataset["id"];
      if (id && onOpenBlock) {
        e.preventDefault();
        onOpenBlock(id);
      }
      return;
    }
    if (shortcut === "connect" && connectionsDisabled) {
      // never ignore a key silently: say why nothing happened
      polite("Workspace is out of date, reconnecting. Connecting is paused until it is up to date.");
      e.preventDefault();
      return;
    }
    if (shortcut !== "connect") return;
    const port = t.closest<HTMLElement>(".nx-port");
    const nodeEl = t.closest<HTMLElement>(".react-flow__node");
    const nodeId = nodeEl?.dataset["id"];
    if (!nodeId) return;
    if (nodeId.startsWith("agent:")) onKeyboardConnect?.({ kind: "agent", agentId: nodeId.slice("agent:".length) });
    else onKeyboardConnect?.({ kind: "target", targetKey: nodeId, focusResourceId: port?.dataset["id"] });
    e.preventDefault();
  };

  // React Flow built-in deletion is disabled (deleteKeyCode={null}); a "remove" change is also ignored here, so a block disappears
  // only when server data no longer contains it (FR-035, contracts/canvas-interactions.md §3).
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setNodes((prev) => applyNodeChanges(changes.filter((c) => c.type !== "remove"), prev));
  }, []);

  // React Flow reports an empty selection while it unmounts; that must not overwrite what the person had selected (FR-024)
  const alive = useRef(true);
  useLayoutEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const onSelectionChange = useCallback(({ nodes: selected }: OnSelectionChangeParams) => {
    if (!restored.current || !alive.current) return;
    writeSelection(selected.map((n) => n.id));
  }, []);

  const [highlight, setHighlight] = useState<string | null>(null);
  highlightRef.current = highlight;
  useEffect(() => {
    setNodes((prev) => prev.map((n) => ({ ...n, className: [n.className?.replace(/\bnx-highlight\b/g, "").trim(), n.id === highlight ? "nx-highlight" : ""].filter(Boolean).join(" ") })));
  }, [highlight]);
  useEffect(() => {
    if (!highlight) return;
    const t = setTimeout(() => {
      setHighlight(null);
    }, 2500);
    return () => {
      clearTimeout(t);
    };
  }, [highlight]);

  // The page talks to the canvas through window events (the toolbar and palette live outside the React Flow provider).
  useEffect(() => {
    const onFit = (): void => {
      void flow.fitView({ duration: 200, padding: 0.2 });
    };
    const onJump = (ev: Event): void => {
      const key = (ev as CustomEvent<{ key: string }>).detail.key;
      const target = arrangement.blocks[key];
      const block = blocks.find((b) => b.key === key);
      if (!target || !block) return;
      const size = estimateSize(block);
      void flow.setCenter(target.x + size.w / 2, target.y + size.h / 2, { zoom: Math.max(flow.getZoom(), 0.8), duration: 250 });
      setHighlight(key);
    };
    const onCenterCreate = (ev: Event): void => {
      requestCenter((ev as CustomEvent<{ kind?: "agent" | "environment" | "resource" | "models" } | undefined>).detail?.kind);
    };
    const onZoom = (ev: Event): void => {
      const dir = (ev as CustomEvent<{ dir: "in" | "out" | "reset" }>).detail.dir;
      if (dir === "in") void flow.zoomIn({ duration: 150 });
      else if (dir === "out") void flow.zoomOut({ duration: 150 });
      else void flow.zoomTo(1, { duration: 150 });
    };
    const onAnnotate = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ kind: string; at?: { x: number; y: number } }>).detail;
      if (!isAnnotationKind(detail.kind)) return;
      const kind: AnnotationKind = detail.kind;
      const rect = wrapper.current?.getBoundingClientRect();
      const center = rect ? flow.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
      const at = detail.at ?? { x: center.x - 100, y: center.y - 60 };
      const created = createAnnotation(kind, at, workspaceStore().getSnapshot().annotations);
      if (!created) return;
      workspaceStore().setAnnotations([...workspaceStore().getSnapshot().annotations, created]);
      if (workspaceStore().getSnapshot().annotationsHidden) workspaceStore().setAnnotationsHidden(false);
      if (kind === "note" || kind === "text" || kind === "group") setEditing(created.id);
    };
    window.addEventListener("nexus:canvas-annotate", onAnnotate);
    window.addEventListener("nexus:canvas-zoom", onZoom);
    window.addEventListener("nexus:canvas-fit", onFit);
    window.addEventListener("nexus:canvas-jump", onJump);
    window.addEventListener("nexus:canvas-create-center", onCenterCreate);
    return () => {
      window.removeEventListener("nexus:canvas-annotate", onAnnotate);
      window.removeEventListener("nexus:canvas-zoom", onZoom);
      window.removeEventListener("nexus:canvas-fit", onFit);
      window.removeEventListener("nexus:canvas-jump", onJump);
      window.removeEventListener("nexus:canvas-create-center", onCenterCreate);
    };
  }, [flow, arrangement.blocks, blocks, requestCenter]);

  return (
    <AnnotationActionsContext.Provider value={annotationActions}>
      <div
        ref={wrapper}
        className="nx-canvas relative h-full w-full"
        onKeyDown={onKeyDown}
        onKeyDownCapture={onKeyDownCapture}
        onContextMenu={(e) => {
          // right-click on the empty canvas opens the create menu at that spot (not the browser's menu)
          if (!onRequestCreate || !(e.target as HTMLElement).classList.contains("react-flow__pane")) return;
          e.preventDefault();
          const screen = { x: e.clientX, y: e.clientY };
          onRequestCreate({ screen, flow: flow.screenToFlowPosition(screen) });
        }}
        onDoubleClick={(e) => {
          if (!onRequestCreate || !(e.target as HTMLElement).classList.contains("react-flow__pane")) return;
          const screen = { x: e.clientX, y: e.clientY };
          onRequestCreate({ screen, flow: flow.screenToFlowPosition(screen) });
        }}
        data-testid="workspace-canvas" data-zoom={lowZoom ? "low" : "normal"} style={{ zIndex: "var(--nx-z-canvas)" }}>
        <p id={HELP_ID} className="sr-only">
          Workspace canvas. Tab moves between blocks. Press Enter or Space to select one, the arrow keys to move it, and Escape to deselect.
        </p>
        <ReactFlow
          aria-label="Workspace canvas"
          aria-describedby={HELP_ID}
          nodes={nodes}
          edges={edges}
          edgeTypes={edgeTypes}
          isValidConnection={isValidConnection}
          onConnect={onConnect}
          onConnectEnd={onConnectEnd}
          onNodeDoubleClick={(_e, node) => {
            onOpenBlock?.(node.id);
          }}
          onEdgeClick={(_e, edge) => {
            onOpenConnection?.(edge.id);
          }}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onSelectionChange={onSelectionChange}
          onNodeDragStart={(_e, node) => {
            workspaceStore().setBusy(true);
            if (node.type === "group") {
              // membership is decided now, from what lies fully inside the box; it is never stored
              const snapshot = workspaceStore().getSnapshot();
              const group = snapshot.annotations.find((a) => a.id === node.id);
              if (!group) return;
              const box = annotationBox(group);
              const items: Item[] = [
                ...blocks.flatMap((b) => {
                  const at = snapshot.blocks[b.key];
                  const measured = flow.getNode(b.key)?.measured;
                  const est = estimateSize(b);
                  return at ? [{ id: b.key, x: at.x, y: at.y, w: measured?.width ?? est.w, h: measured?.height ?? est.h }] : [];
                }),
                ...snapshot.annotations.filter((a) => a.id !== group.id).map((a) => ({ id: a.id, ...annotationBox(a) })),
              ];
              groupDrag.current = startGroupDrag({ id: group.id, ...box }, items);
            }
          }}
          onNodeDrag={(_e, node) => {
            const drag = groupDrag.current;
            if (!drag || node.id !== drag.groupId) return;
            const next = memberPositions(drag, node.position);
            setNodes((prev) => prev.map((n) => (next.has(n.id) ? { ...n, position: next.get(n.id) ?? n.position } : n)));
          }}
          onNodeDragStop={(_e, node) => {
            const store = workspaceStore();
            store.setBusy(false);
            const drag = groupDrag.current;
            groupDrag.current = null;
            const moved = new Map<string, { x: number; y: number }>(drag ? memberPositions(drag, node.position) : []);
            moved.set(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) });
            const blockPositions: Record<string, { x: number; y: number }> = {};
            let annotations = store.getSnapshot().annotations;
            for (const [id, to] of moved) {
              const a = annotations.find((x) => x.id === id);
              if (a) {
                const box = annotationBox(a);
                annotations = annotations.map((x) => (x.id === id ? moveAnnotation(x, to.x - box.x, to.y - box.y) : x));
              } else blockPositions[id] = to;
            }
            if (Object.keys(blockPositions).length > 0) store.setBlockPositions(blockPositions);
            if (annotations !== store.getSnapshot().annotations) store.setAnnotations(annotations);
          }}
          onMoveEnd={(_e, vp) => {
            workspaceStore().setViewport({ x: vp.x, y: vp.y, zoom: vp.zoom });
          }}
          defaultViewport={initialViewport.current}
          fitView={!workspaceStore().hasStored && arrangement.viewport.zoom === 1 && arrangement.viewport.x === 0 && arrangement.viewport.y === 0}
          fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
          minZoom={0.1}
          maxZoom={2}
          deleteKeyCode={null}
          nodesFocusable
          edgesFocusable
          autoPanOnNodeFocus
          onlyRenderVisibleElements={desired.length > CULL_ABOVE}
          elevateEdgesOnSelect
          connectOnClick={false}
          ariaLabelConfig={ARIA_LABELS}
          panOnScroll={false}
          zoomOnDoubleClick={false}
          proOptions={{ hideAttribution: false }}
        >
          <Background variant={BackgroundVariant.Dots} gap={24} size={1.5} />
          <MiniMap pannable zoomable ariaLabel="Overview map of the workspace" />
          <Controls showInteractive={false} showFitView={false} />
          {children}
        </ReactFlow>
      </div>
    </AnnotationActionsContext.Provider>
  );
}

/** The workspace canvas: derived blocks at their remembered positions, pan/zoom remembered, no deletion without the server. */
export function WorkspaceCanvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
