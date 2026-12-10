import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { CommandPalette, type PaletteItem } from "../../shared/ui/command-palette";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { EditDialog } from "../agents/dialogs";
import { HomeApprovals } from "../approvals/home-approvals";
import { CreateEnvironmentDialog } from "../environments/create-dialog";
import { useEnvironmentTemplates, useEnvironments } from "../environments/api";
import { ManualResourceDialog } from "../resources/manual-form";
import { celebrate } from "../../shared/personality/celebrate";
import { WorkspaceActionsContext, type WorkspaceActions } from "./actions";
import { WorkspaceCanvas } from "./canvas";
import { CreateMenu, type CreatePick, type CreateSpot } from "./create/create-menu";
import { QuickAgent } from "./create/quick-agent";
import { QuickMachine } from "./create/quick-machine";
import { QuickPopover } from "./create/quick-popover";
import { QuickResource } from "./create/quick-resource";
import { onWorkspaceNotice, useArrangement, workspaceStore } from "./data/arrangement";
import { useWorkspaceActivity } from "./data/use-activity";
import { useLiveWorkspace, useWorkspaceAnnouncements } from "./data/use-live-workspace";
import { useWorkspaceData } from "./data/use-workspace-data";
import { DeleteBlockFlow } from "./delete-flows";
import { FirstRun } from "./first-run";
import { isAnnotationKind } from "./model/annotations";
import { pickScreenMachines } from "./model/screen-view";
import { agentKey, environmentKey } from "./model/graph";
import { DEFAULT_SIZE, autoLayout } from "./model/layout";
import { estimateSize, findFreeSlot } from "./model/placement";
import type { BlockKey } from "./model/arrangement-schema";
import type { Block } from "./model/types";
import { deriveConnections } from "./model/bundles";
import { applyLive } from "./model/live-blocks";
import { ApprovalPopover, type ApprovalTarget } from "./panels/approval-popover";
import { ConnectCombobox, type ConnectSource } from "./panels/connect-combobox";
import { ConnectPanel, type ConnectDraft } from "./panels/connect-panel";
import { ConnectionPanel } from "./panels/connection-panel";
import { PendingConnectPanel } from "./panels/pending-connect-panel";
import { ConversationView } from "../conversations/conversation-view";
import { AgentCard } from "./side/agent-card";
import { MachinePanel } from "./side/machine-panel";
import { OverviewPanel } from "../dashboard/overview-panel";
import { ModelsPanel } from "./side/models-panel";
import { blockKeyOf, fromTarget, toTarget, type OpenTarget } from "./side/open-param";
import { ResourcePanel } from "./side/resource-panel";
import { SidePanel } from "./side/side-panel";
import { KeyboardHelp } from "./keyboard-help";
import { WorkspaceOutline } from "./outline";
import { StaleBar } from "./stale-bar";
import { StatusStrip } from "./status-strip";
import { CanvasToolbar } from "./toolbar";
import { useCanvasKeys, type CanvasKeyHandlers } from "./use-canvas-keys";

const fireCanvas = (name: "fit" | "jump" | "create-center" | "zoom", detail?: unknown): void => {
  window.dispatchEvent(new CustomEvent(`nexus:canvas-${name}`, { detail }));
};

const KIND_LABEL: Record<Block["kind"], string> = { agent: "Agent", environment: "Machine", resource: "Resource" };

type Point = { x: number; y: number };

/** A quick-create form open at the click spot (data-model §2.8 QuickCreateDraft). */
interface QuickDraft {
  readonly kind: "agent" | "environment" | "resource";
  readonly at: Point;
  readonly screen: Point;
  /** Drag-to-empty: the agent whose line was dropped here; the connect panel opens once the item exists. */
  readonly connectFrom?: string | undefined;
  /** The full form (Advanced…) instead of the quick one. */
  readonly advanced?: boolean;
  /** Machine the quick resource form is bound to. */
  readonly environmentId?: string | undefined;
}

/** The main screen (route `/`): the canvas of agents, machines and resources, with the approvals tray kept above it. */
export function WorkspacePage() {
  const base = useWorkspaceData();
  const sync = useLiveWorkspace();
  const { live, approvals } = useWorkspaceActivity();
  // live work (activity, in use, approval pins, busy lines) is laid over the blocks derived from the lists; never persisted
  const data = useMemo(() => {
    const blocks = applyLive(base.blocks, live);
    const agentNames = Object.fromEntries(base.agents.map((a) => [a.id, a.name]));
    const connections = deriveConnections({ grants: base.grants, blocks, policies: base.policies, busyPairs: live.busyPairs, agentNames });
    return { ...base, blocks, connections };
  }, [base, live]);
  const qc = useQueryClient();
  const environments = useEnvironments();
  const templates = useEnvironmentTemplates();
  const arrangement = useArrangement();
  const navigate = useNavigate();
  const { open, conversation: conversationParam } = useSearch({ from: "/map" });
  const [menu, setMenu] = useState<CreateSpot | null>(null);
  const [quick, setQuick] = useState<QuickDraft | null>(null);
  const [deleting, setDeleting] = useState<Block | null>(null);
  const [palette, setPalette] = useState(false);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [screenMax, setScreenMax] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<ConnectDraft | null>(null);
  const [pending, setPending] = useState<{ agentId: string; environmentId: string } | null>(null);
  const [openConn, setOpenConn] = useState<{ key: string; focusRemove: boolean } | null>(null);
  const [approvalTarget, setApprovalTarget] = useState<ApprovalTarget | null>(null);
  const [kbSource, setKbSource] = useState<ConnectSource | null>(null);
  /** A block just created: once it exists in the data, the canvas brings it into view (it may have been placed in a free slot off-screen). */
  /** Last known name per block key, so a panel can say "{Machine} was deleted" after the block is gone. */
  const lastNames = useRef(new Map<string, string>());
  for (const b of data.blocks) lastNames.current.set(b.key, b.name);
  const [reveal, setReveal] = useState<string | null>(null);
  useWorkspaceAnnouncements(data.blocks, data.allFetched);

  useEffect(() => workspaceStore().attach(), []);
  useEffect(() => onWorkspaceNotice(setNotice), []);
  // Esc cancels a draft line or closes the access panel from anywhere on the canvas (a draft creates nothing)
  useEffect(() => {
    const onEsc = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector("dialog[open]")) return;
      setDraft((d) => (d ? null : d));
      setOpenConn((c) => (c ? null : c));
    };
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("keydown", onEsc);
    };
  }, []);

  useEffect(() => {
    if (!reveal || !data.blocks.some((b) => b.key === reveal)) return;
    const t = setTimeout(() => {
      fireCanvas("jump", { key: reveal });
      setReveal(null);
    }, 150);
    return () => {
      clearTimeout(t);
    };
  }, [reveal, data.blocks]);

  const tidy = useCallback(() => {
    const positions = autoLayout(data.blocks.map((b) => ({ key: b.key, size: estimateSize(b), column: b.kind === "agent" ? 0 : 1 })));
    workspaceStore().setBlockPositions(positions);
    setTimeout(() => {
      fireCanvas("fit");
    }, 60);
  }, [data.blocks]);

  const keyHandlers = useMemo<CanvasKeyHandlers>(
    () => ({
      palette: () => { setPalette(true); },
      outline: () => { setOutlineOpen((o) => !o); },
      fit: () => { fireCanvas("fit"); },
      tidy,
      "zoom-in": () => { fireCanvas("zoom", { dir: "in" }); },
      "zoom-out": () => { fireCanvas("zoom", { dir: "out" }); },
      "zoom-reset": () => { fireCanvas("zoom", { dir: "reset" }); },
      "create-menu": () => { fireCanvas("create-center"); },
      help: () => { setHelpOpen(true); },
      "new-note": () => { window.dispatchEvent(new CustomEvent("nexus:canvas-annotate", { detail: { kind: "note" } })); },
      "toggle-annotations": () => {
        const store = workspaceStore();
        store.setAnnotationsHidden(!store.getSnapshot().annotationsHidden);
      },
    }),
    [tidy],
  );
  useCanvasKeys(keyHandlers);

  // ---- side panel: the `open` search param is the source of truth (Zod-validated by the route) ------------------------
  const target = useMemo(() => toTarget(open), [open]);
  const openPanel = useCallback(
    (next: OpenTarget): void => {
      void navigate({ to: "/map", search: { open: fromTarget(next) } });
    },
    [navigate],
  );
  const closePanel = useCallback((): void => {
    setScreenMax(false);
    const key = target ? blockKeyOf(target) : null;
    void navigate({ to: "/map", search: {} });
    // focus goes back to the block the panel was opened from; the viewport and selection are never touched
    if (key) {
      // the panel unmounts a moment after the navigation, which would drop focus to the page: keep returning it for a few frames
      let frames = 0;
      const back = (): void => {
        const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${key}"]`);
        if (node && document.activeElement !== node) node.focus({ preventScroll: true });
        if (++frames < 12) requestAnimationFrame(back);
      };
      requestAnimationFrame(back);
    }
  }, [navigate, target]);

  // ---- creating ------------------------------------------------------------------------------------------------------
  const beginCreate = useCallback(
    (kind: CreatePick, spot: CreateSpot): void => {
      if (kind === "models") {
        openPanel({ kind: "models" });
        return;
      }
      if (kind === "integration" || kind === "host") return;
      if (isAnnotationKind(kind)) {
        window.dispatchEvent(new CustomEvent("nexus:canvas-annotate", { detail: { kind, ...(spot.kind ? {} : { at: spot.flow }) } }));
        return;
      }
      setQuick({ kind, at: spot.flow, screen: spot.screen, ...(spot.connectFrom ? { connectFrom: spot.connectFrom } : {}), ...(kind === "resource" ? { advanced: true } : {}) });
    },
    [openPanel],
  );
  const openCreate = useCallback(
    (spot: CreateSpot) => {
      if (spot.kind) beginCreate(spot.kind, spot);
      else setMenu(spot);
    },
    [beginCreate],
  );
  const startCreate = (kind: CreatePick): void => {
    if (!menu) return;
    beginCreate(kind, menu);
    setMenu(null);
  };
  const closeQuick = (): void => {
    setQuick(null);
  };

  const actions = useMemo<WorkspaceActions>(
    () => ({
      requestDelete: setDeleting,
      openBlock: (b) => {
        openPanel({ kind: b.kind, id: b.id });
      },
      openApprovals: (t) => {
        setApprovalTarget(t);
      },
      stale: sync.stale,
      addResource: (environmentId) => {
        const rect = document.querySelector('[data-testid="workspace-canvas"]')?.getBoundingClientRect();
        const screen = { x: (rect?.left ?? 0) + (rect?.width ?? 600) / 2 - 190, y: (rect?.top ?? 0) + 120 };
        setQuick({ kind: "resource", at: { x: 0, y: 0 }, screen, environmentId });
      },
    }),
    [openPanel, sync.stale],
  );

  const items = useMemo<PaletteItem[]>(() => {
    const jump = data.blocks.map((b) => ({ id: b.key, label: b.name, hint: KIND_LABEL[b.kind], group: "Jump to", onSelect: () => { fireCanvas("jump", { key: b.key }); } }));
    const ports = data.blocks.flatMap((b) =>
      b.kind === "environment" ? b.ports.map((p) => ({ id: `port:${p.resourceId}`, label: p.name, hint: `${p.type} on ${b.name}`, group: "Jump to", onSelect: () => { fireCanvas("jump", { key: b.key }); } })) : [],
    );
    const actionsList: PaletteItem[] = [
      { id: "act:agent", label: "New agent", group: "Actions", onSelect: () => { fireCanvas("create-center", { kind: "agent" }); } },
      { id: "act:machine", label: "New machine", group: "Actions", onSelect: () => { fireCanvas("create-center", { kind: "environment" }); } },
      { id: "act:overview", label: "Overview", group: "Actions", onSelect: () => { openPanel({ kind: "overview" }); } },
      { id: "act:models", label: "Model connections", group: "Actions", onSelect: () => { openPanel({ kind: "models" }); } },
      { id: "act:fit", label: "Fit everything", group: "Actions", onSelect: () => { fireCanvas("fit"); } },
      { id: "act:tidy", label: "Tidy up", group: "Actions", onSelect: tidy },
    ];
    return [...jump, ...ports, ...actionsList];
  }, [data.blocks, tidy, openPanel]);

  if (data.isPending) return <LoadingState label="Loading your workspace…" skeleton />;
  if (data.isError) return <ErrorState error={data.error} title="Could not load the workspace" onRetry={data.refetch} />;

  const empty = data.blocks.length === 0;
  // A new block goes to the click spot, or to the nearest free slot when something already sits there (never on top of another block).
  const place = (key: BlockKey, at: Point, kind: "agent" | "environment"): void => {
    const store = workspaceStore();
    const stored = store.getSnapshot().blocks;
    const boxes = data.blocks.flatMap((b) => {
      const p = stored[b.key];
      return p ? [{ ...p, ...estimateSize(b) }] : [];
    });
    const slot = findFreeSlot(boxes, DEFAULT_SIZE[kind], at);
    store.setBlockPosition(key, { x: Math.round(slot.x), y: Math.round(slot.y) });
    setReveal(key);
  };
  const dropDraft = (): void => {
    setDraft(null);
    setPending(null);
  };

  const sidePanel = (() => {
    if (!target) return null;
    const width = arrangement.panelWidth;
    const resize = (w: number): void => {
      workspaceStore().setPanelWidth(w);
    };
    if (target.kind === "overview") {
      return (
        <SidePanel label="Overview" testId="overview-panel" width={width} onWidth={resize} onClose={closePanel}>
          <OverviewPanel onCreateAgent={() => { fireCanvas("create-center", { kind: "agent" }); }} onJump={(key) => { fireCanvas("jump", { key }); }} />
        </SidePanel>
      );
    }
    if (target.kind === "models") {
      return (
        <SidePanel label="Model connections" testId="models-panel" width={width} onWidth={resize} onClose={closePanel}>
          <ModelsPanel />
        </SidePanel>
      );
    }
    const block = data.blocks.find((b) => b.key === fromTarget(target));
    // Spec 003 (FR-021): the conversations of a deleted agent stay readable, so a link to one still opens it, read-only
    if (!block && target.kind === "agent" && conversationParam && data.allFetched) {
      return (
        <SidePanel label="Conversation with a deleted agent" testId="deleted-agent-conversation" width={width} onWidth={resize} onClose={closePanel}>
          <ConversationView conversationId={conversationParam} onClose={closePanel} />
        </SidePanel>
      );
    }
    if (!block) {
      return (
        <SidePanel label="Not available" testId="side-missing" width={width} onWidth={resize} onClose={closePanel}>
          <h2 className="text-[length:var(--nx-text-xl)]">No longer there</h2>
          <p className="text-sm" role="status" data-testid="side-deleted">
            {data.allFetched ? `${lastNames.current.get(fromTarget(target)) ?? "This item"} was deleted.` : "Loading…"}
          </p>
        </SidePanel>
      );
    }
    if (block.kind === "environment") {
      return (
        <SidePanel label={`Machine: ${block.name}`} testId="machine-panel" dataId={block.id} width={width} onWidth={resize} onClose={closePanel}>
          <MachinePanel block={block} />
        </SidePanel>
      );
    }
    if (block.kind === "agent") {
      return (
        <SidePanel label={`Agent: ${block.name}`} testId="agent-card" dataId={block.id} width={width} onWidth={resize} onClose={closePanel} maximized={screenMax} onRestore={() => { setScreenMax(false); }}>
          <AgentCard block={block} summary={data.agents.find((a) => a.id === block.id)} onWiden={() => { resize(Math.max(width, 720)); }} onWidenScreen={() => { resize(Math.max(width, 960)); }} machines={pickScreenMachines(data.blocks, data.connections, block.id)} panelWidth={width} maximized={screenMax} onMaximize={setScreenMax} />
        </SidePanel>
      );
    }
    return (
      <SidePanel label={`Resource: ${block.name}`} testId="resource-panel" dataId={block.id} width={width} onWidth={resize} onClose={closePanel}>
        <ResourcePanel block={block} />
      </SidePanel>
    );
  })();

  const connectAfterCreate = (agentId: string | undefined, environmentId: string, focusResourceId?: string): void => {
    if (!agentId) return;
    setOpenConn(null);
    if (focusResourceId) setDraft({ agentId, targetKey: environmentKey(environmentId), focusResourceId });
    else setPending({ agentId, environmentId });
  };
  const agentName = quick?.connectFrom ? data.agents.find((a) => a.id === quick.connectFrom)?.name : undefined;

  return (
    <WorkspaceActionsContext.Provider value={actions}>
      <div className="flex h-[calc(100dvh-6rem)] min-h-[28rem] flex-col gap-2 p-2 md:h-screen md:p-3">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="text-[length:var(--nx-text-xl)]" id="page-title" tabIndex={-1}>
            Workspace
          </h1>
          <CanvasToolbar
            onCreate={() => {
              fireCanvas("create-center");
            }}
            onSearch={() => {
              setPalette(true);
            }}
            onFit={() => {
              fireCanvas("fit");
            }}
            onTidy={tidy}
            onModels={() => {
              openPanel({ kind: "models" });
            }}
            onOverview={() => {
              openPanel({ kind: "overview" });
            }}
            annotationsHidden={arrangement.annotationsHidden}
            onToggleAnnotations={() => {
              workspaceStore().setAnnotationsHidden(!arrangement.annotationsHidden);
            }}
            onOutline={() => {
              setOutlineOpen((o) => !o);
            }}
            outlineOpen={outlineOpen}
            onHelp={() => {
              setHelpOpen(true);
            }}
            disabled={sync.stale}
          />
          <StatusStrip blocks={data.blocks} />
          <StaleBar stale={sync.stale} />
          {notice ? (
            <p role="status" className="text-sm text-[var(--nx-status-attention-ink)]">
              {notice}
            </p>
          ) : null}
        </header>
        <div className="max-h-56 overflow-auto">
          <HomeApprovals />
        </div>
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-[var(--nx-radius-lg)] border border-[var(--nx-line)]" style={{ "--nx-side-w": target ? `${String(arrangement.panelWidth)}px` : "0px" } as React.CSSProperties}>
          <WorkspaceCanvas
            blocks={data.blocks}
            allFetched={data.allFetched}
            onRequestCreate={openCreate}
            connections={data.connections}
            connectionsDisabled={sync.stale}
            onConnectRequest={(d) => {
              setOpenConn(null);
              setPending(null);
              setDraft(d);
            }}
            onOpenConnection={(key, opts) => {
              dropDraft();
              setOpenConn({ key, focusRemove: opts?.focusRemove ?? false });
            }}
            onOpenBlock={(key) => {
              const block = data.blocks.find((b) => b.key === key);
              if (block) openPanel({ kind: block.kind, id: block.id });
            }}
            onDeleteBlock={(key) => {
              const block = data.blocks.find((b) => b.key === key);
              if (block) setDeleting(block);
            }}
            onOpenApprovals={(key) => {
              const block = data.blocks.find((b) => b.key === key);
              if (!block) return;
              if (block.kind === "environment") {
                const port = block.ports.find((p) => (p.pin?.count ?? 0) > 0);
                if (port) setApprovalTarget({ kind: "resource", id: port.resourceId });
              } else setApprovalTarget({ kind: block.kind, id: block.id });
            }}
            onConnectToEmpty={(drop) => {
              setMenu({ screen: drop.screen, flow: drop.flow, connectFrom: drop.agentId });
            }}
            onKeyboardConnect={setKbSource}
          />
          {draft ? (
            <ConnectPanel
              key={`${draft.agentId}:${draft.targetKey}:${draft.focusResourceId ?? ""}`}
              draft={draft}
              data={data}
              stale={sync.stale}
              onClose={() => {
                setDraft(null);
              }}
              onOpenConnection={(key) => {
                setDraft(null);
                setOpenConn({ key, focusRemove: false });
              }}
            />
          ) : null}
          {pending ? (
            <PendingConnectPanel
              key={`${pending.agentId}:${pending.environmentId}`}
              agentId={pending.agentId}
              environmentId={pending.environmentId}
              data={data}
              stale={sync.stale}
              onClose={() => {
                setPending(null);
              }}
            />
          ) : null}
          {openConn ? (
            <ConnectionPanel
              key={openConn.key}
              connectionKey={openConn.key}
              data={data}
              stale={sync.stale}
              focusRemove={openConn.focusRemove}
              onClose={() => {
                setOpenConn(null);
              }}
            />
          ) : null}
          {approvalTarget ? (
            <ApprovalPopover
              key={`${approvalTarget.kind}:${approvalTarget.id}`}
              target={approvalTarget}
              stale={sync.stale}
              onClose={() => {
                setApprovalTarget(null);
              }}
            />
          ) : null}
          {outlineOpen ? (
            <WorkspaceOutline
              blocks={data.blocks}
              connections={data.connections}
              approvals={approvals}
              annotations={arrangement.annotationsHidden ? [] : arrangement.annotations}
              onRemoveAnnotation={(id) => {
                workspaceStore().setAnnotations(arrangement.annotations.filter((a) => a.id !== id));
              }}
              stale={sync.stale}
              onJump={(key) => { fireCanvas("jump", { key }); }}
              onOpen={(b) => { openPanel({ kind: b.kind, id: b.id }); }}
              onConnect={setKbSource}
              onOpenConnection={(key, opts) => {
                dropDraft();
                setOpenConn({ key, focusRemove: opts?.focusRemove ?? false });
              }}
              onReviewApproval={setApprovalTarget}
              onDelete={setDeleting}
              onClose={() => { setOutlineOpen(false); }}
            />
          ) : null}
          {sidePanel}
          {empty ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4" style={{ zIndex: "var(--nx-z-panel)" }}>
              <FirstRun
                onCreateAgent={() => {
                  beginCreate("agent", { screen: { x: window.innerWidth / 2 - 190, y: 140 }, flow: { x: 0, y: 0 } });
                }}
                onCreateMachine={() => {
                  beginCreate("environment", { screen: { x: window.innerWidth / 2 - 190, y: 140 }, flow: { x: DEFAULT_SIZE.agent.w + 280, y: 0 } });
                }}
              />
            </div>
          ) : null}
        </div>
      </div>

      <CreateMenu
        spot={menu}
        onPick={startCreate}
        onClose={() => {
          setMenu(null);
        }}
      />
      {quick && !quick.advanced ? (
        <QuickPopover screen={quick.screen} label={quick.kind === "agent" ? "New agent" : quick.kind === "environment" ? "New machine" : "Add resource"} onCancel={closeQuick}>
          {quick.connectFrom ? <p className="mb-2 text-sm text-[var(--nx-ink-2)]">{agentName ?? "The agent"} will be connected to what you create here.</p> : null}
          {quick.kind === "agent" ? (
            <QuickAgent
              existingCount={data.agents.length}
              onCancel={closeQuick}
              onAdvanced={() => {
                setQuick({ ...quick, advanced: true });
              }}
              onDone={(a) => {
                if (data.agents.length === 0) celebrate("agent"); // the first agent
                place(agentKey(a.id), quick.at, "agent");
                closeQuick();
              }}
            />
          ) : null}
          {quick.kind === "environment" ? (
            <QuickMachine
              existingCount={(environments.data ?? []).length}
              onCancel={closeQuick}
              onAdvanced={() => {
                setQuick({ ...quick, advanced: true });
              }}
              onDone={(env) => {
                place(environmentKey(env.id), quick.at, "environment");
                closeQuick();
                connectAfterCreate(quick.connectFrom, env.id);
              }}
            />
          ) : null}
          {quick.kind === "resource" && quick.environmentId ? (
            <QuickResource
              environmentId={quick.environmentId}
              environmentName={data.blocks.find((b) => b.key === environmentKey(quick.environmentId ?? ""))?.name ?? "this machine"}
              onCancel={closeQuick}
              onDone={closeQuick}
            />
          ) : null}
        </QuickPopover>
      ) : null}
      <EditDialog
        agentId={null}
        creating={quick?.advanced === true && quick.kind === "agent"}
        onClose={closeQuick}
        onCreated={(a) => {
          if (quick) place(agentKey(a.id), quick.at, "agent");
        }}
      />
      <CreateEnvironmentDialog
        open={quick?.advanced === true && quick.kind === "environment"}
        templates={templates.data ?? []}
        onClose={closeQuick}
        onCreated={(e) => {
          if (!quick) return;
          place(environmentKey(e.id), quick.at, "environment");
          connectAfterCreate(quick.connectFrom, e.id);
        }}
      />
      <ManualResourceDialog
        open={quick?.advanced === true && quick.kind === "resource"}
        environments={environments.data ?? []}
        onClose={closeQuick}
        onCreated={(r) => {
          if (quick?.connectFrom && r.originId) connectAfterCreate(quick.connectFrom, r.originId, r.id);
        }}
      />
      <DeleteBlockFlow
        block={deleting}
        onClose={() => {
          setDeleting(null);
          void qc.invalidateQueries({ queryKey: ["resources"] });
        }}
      />
      <ConnectCombobox
        source={kbSource}
        data={data}
        onPick={(d) => {
          setKbSource(null);
          setOpenConn(null);
          setPending(null);
          setDraft(d);
        }}
        onClose={() => {
          setKbSource(null);
        }}
      />
      <KeyboardHelp open={helpOpen} onClose={() => { setHelpOpen(false); }} />
      <CommandPalette
        open={palette}
        onClose={() => {
          setPalette(false);
        }}
        items={items}
      />
    </WorkspaceActionsContext.Provider>
  );
}
