import { Background, BackgroundVariant, Controls, MiniMap, ReactFlow, ReactFlowProvider, applyNodeChanges, useReactFlow, useStore, type AriaLabelConfig, type Node, type Connection as FlowConnection, type EdgeTypes, type NodeChange, type NodeTypes, type OnSelectionChangeParams } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./canvas.css";
import { useArrangement, workspaceStore } from "./data/arrangement";
import { readSelection, writeSelection } from "./data/selection";
import { autoLayout, type Box } from "./model/layout";
import { columnX, estimateSize, findFreeSlot } from "./model/placement";
import type { Block } from "./model/types";
import { ConnectionEdgeComponent, type ConnectionEdge } from "./edges/connection-edge";
import type { Connection } from "./model/bundles";
import { AgentNodeComponent } from "./nodes/agent-node";
import { EnvironmentNodeComponent } from "./nodes/environment-node";
import { ResourceNodeComponent } from "./nodes/resource-node";

export interface CanvasProps {
  readonly blocks: readonly Block[];
  readonly allFetched: boolean;
  /** Double-click on empty canvas or the toolbar "New…": where the create menu opens and where the block will be placed. */
  readonly onRequestCreate?: (spot: { screen: { x: number; y: number }; flow: { x: number; y: number } }) => void;
  readonly connections?: readonly Connection[];
  /** A line was drawn from an agent to a machine, a port or a resource: opens the connect panel (nothing is created yet). */
  readonly onConnectRequest?: (draft: { agentId: string; targetKey: string; focusResourceId?: string | undefined }) => void;
  readonly onOpenConnection?: (key: string, opts?: { focusRemove?: boolean }) => void;
  /** Keyboard `C`: "Connect to…" for the focused agent block, machine block or port. */
  readonly onKeyboardConnect?: (source: { kind: "agent"; agentId: string } | { kind: "target"; targetKey: string; focusResourceId?: string | undefined }) => void;
  /** Lines cannot be drawn or edited while the workspace is out of date. */
  readonly connectionsDisabled?: boolean;
  readonly children?: ReactNode;
}

const edgeTypes: EdgeTypes = { connection: ConnectionEdgeComponent };
const nodeTypes: NodeTypes = { agent: AgentNodeComponent, environment: EnvironmentNodeComponent, resource: ResourceNodeComponent };

const COLUMN = { agent: 0, other: 520 } as const;
const HELP_ID = "workspace-canvas-help";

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

function nodeFor(b: Block, pos: { x: number; y: number }): Node {
  return { id: b.key, type: b.kind, position: pos, data: { block: b }, ariaLabel: b.a11yLabel, ariaRole: "group", deletable: false };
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

function CanvasInner({ blocks, allFetched, onRequestCreate, connections = [], onConnectRequest, onOpenConnection, onKeyboardConnect, connectionsDisabled = false, children }: CanvasProps) {
  const arrangement = useArrangement();
  const lowZoom = useStore((s) => s.transform[2] < 0.4);
  const flow = useReactFlow();
  usePlacement(blocks, allFetched);
  useReconcile(blocks, allFetched);

  const initialViewport = useRef(arrangement.viewport);
  const restored = useRef(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<string | null>(null);
  const [nodes, setNodes] = useState<Node[]>([]);

  // desired nodes = derived blocks at their stored positions; local state only adds drag/selection transients
  const desired = useMemo(() => blocks.filter((b) => arrangement.blocks[b.key]).map((b) => nodeFor(b, arrangement.blocks[b.key] as { x: number; y: number })), [blocks, arrangement.blocks]);
  useEffect(() => {
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n] as const));
      let selection: Set<string> | null = null;
      if (!restored.current && desired.length > 0) {
        restored.current = true;
        selection = new Set(readSelection((k) => desired.some((d) => d.id === k)).selected);
      }
      return desired.map((d) => {
        const old = byId.get(d.id);
        const selected = selection ? selection.has(d.id) : old?.selected;
        return { ...d, className: highlightRef.current === d.id ? "nx-highlight" : "", ...(old?.dragging ? { position: old.position, dragging: true } : {}), ...(selected !== undefined ? { selected } : {}) };
      });
    });
  }, [desired]);

  // lines are drawn only from server data (grants), never from local state
  const nodeIds = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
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
    if (edgeKey && e.key === "Enter" && !t.closest("[data-connection]")) {
      e.preventDefault();
      onOpenConnection?.(edgeKey);
      return;
    }
    if (e.key.toLowerCase() !== "c" || connectionsDisabled) return;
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

  const onSelectionChange = useCallback(({ nodes: selected }: OnSelectionChangeParams) => {
    if (!restored.current) return;
    writeSelection(selected.map((n) => n.id));
  }, []);

  const [highlight, setHighlight] = useState<string | null>(null);
  highlightRef.current = highlight;
  useEffect(() => {
    setNodes((prev) => prev.map((n) => ({ ...n, className: n.id === highlight ? "nx-highlight" : "" })));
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
    const onCenterCreate = (): void => {
      const rect = wrapper.current?.getBoundingClientRect();
      if (!rect || !onRequestCreate) return;
      const screen = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      onRequestCreate({ screen, flow: flow.screenToFlowPosition(screen) });
    };
    window.addEventListener("nexus:canvas-fit", onFit);
    window.addEventListener("nexus:canvas-jump", onJump);
    window.addEventListener("nexus:canvas-create-center", onCenterCreate);
    return () => {
      window.removeEventListener("nexus:canvas-fit", onFit);
      window.removeEventListener("nexus:canvas-jump", onJump);
      window.removeEventListener("nexus:canvas-create-center", onCenterCreate);
    };
  }, [flow, arrangement.blocks, blocks, onRequestCreate]);

  return (
    <div
      ref={wrapper}
      className="nx-canvas relative h-full w-full"
      onKeyDown={onKeyDown}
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
        onEdgeClick={(_e, edge) => {
          onOpenConnection?.(edge.id);
        }}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onSelectionChange={onSelectionChange}
        onNodeDragStart={() => {
          workspaceStore().setBusy(true);
        }}
        onNodeDragStop={(_e, node) => {
          const store = workspaceStore();
          store.setBusy(false);
          store.setBlockPosition(node.id, { x: Math.round(node.position.x), y: Math.round(node.position.y) });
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
        onlyRenderVisibleElements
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
