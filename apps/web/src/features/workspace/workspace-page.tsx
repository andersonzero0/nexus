import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CommandPalette, type PaletteItem } from "../../shared/ui/command-palette";
import { ErrorState, LoadingState } from "../../shared/ui/states";
import { EditDialog } from "../agents/dialogs";
import { HomeApprovals } from "../approvals/home-approvals";
import { CreateEnvironmentDialog } from "../environments/create-dialog";
import { useEnvironmentTemplates, useEnvironments } from "../environments/api";
import { ManualResourceDialog } from "../resources/manual-form";
import { WorkspaceActionsContext } from "./actions";
import { WorkspaceCanvas } from "./canvas";
import { CreateMenu, type CreateSpot } from "./create/create-menu";
import { onWorkspaceNotice, workspaceStore } from "./data/arrangement";
import { useLiveWorkspace, useWorkspaceAnnouncements } from "./data/use-live-workspace";
import { useWorkspaceData } from "./data/use-workspace-data";
import { DeleteBlockFlow } from "./delete-flows";
import { FirstRun } from "./first-run";
import { agentKey, environmentKey } from "./model/graph";
import { DEFAULT_SIZE, autoLayout } from "./model/layout";
import { estimateSize, findFreeSlot } from "./model/placement";
import type { BlockKey } from "./model/arrangement-schema";
import type { Block } from "./model/types";
import { type RegisteredKind } from "./registry";
import { ConnectCombobox, type ConnectSource } from "./panels/connect-combobox";
import { ConnectPanel, type ConnectDraft } from "./panels/connect-panel";
import { ConnectionPanel } from "./panels/connection-panel";
import { StaleBar } from "./stale-bar";
import { CanvasToolbar } from "./toolbar";

const fireCanvas = (name: "fit" | "jump" | "create-center", detail?: unknown): void => {
  window.dispatchEvent(new CustomEvent(`nexus:canvas-${name}`, { detail }));
};

const KIND_LABEL: Record<Block["kind"], string> = { agent: "Agent", environment: "Machine", resource: "Resource" };

/** The main screen (route `/`): the canvas of agents, machines and resources, with the approvals tray kept above it. */
export function WorkspacePage() {
  const data = useWorkspaceData();
  const sync = useLiveWorkspace();
  const qc = useQueryClient();
  const environments = useEnvironments();
  const templates = useEnvironmentTemplates();
  const [menu, setMenu] = useState<CreateSpot | null>(null);
  const [creating, setCreating] = useState<{ kind: RegisteredKind; at: { x: number; y: number } } | null>(null);
  const [deleting, setDeleting] = useState<Block | null>(null);
  const [palette, setPalette] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<ConnectDraft | null>(null);
  const [openConn, setOpenConn] = useState<{ key: string; focusRemove: boolean } | null>(null);
  const [kbSource, setKbSource] = useState<ConnectSource | null>(null);
  useWorkspaceAnnouncements(data.blocks, data.allFetched);

  useEffect(() => workspaceStore().attach(), []);
  useEffect(() => onWorkspaceNotice(setNotice), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);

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

  const tidy = useCallback(() => {
    const positions = autoLayout(data.blocks.map((b) => ({ key: b.key, size: estimateSize(b), column: b.kind === "agent" ? 0 : 1 })));
    workspaceStore().setBlockPositions(positions);
    setTimeout(() => {
      fireCanvas("fit");
    }, 60);
  }, [data.blocks]);

  const openCreate = useCallback((spot: CreateSpot) => {
    setMenu(spot);
  }, []);
  const startCreate = (kind: RegisteredKind): void => {
    if (!menu) return;
    setCreating({ kind, at: menu.flow });
    setMenu(null);
  };

  const actions = useMemo(() => ({ requestDelete: setDeleting }), []);
  const items = useMemo<PaletteItem[]>(() => {
    const jump = data.blocks.map((b) => ({ id: b.key, label: b.name, hint: KIND_LABEL[b.kind], group: "Jump to", onSelect: () => { fireCanvas("jump", { key: b.key }); } }));
    const ports = data.blocks.flatMap((b) =>
      b.kind === "environment" ? b.ports.map((p) => ({ id: `port:${p.resourceId}`, label: p.name, hint: `${p.type} on ${b.name}`, group: "Jump to", onSelect: () => { fireCanvas("jump", { key: b.key }); } })) : [],
    );
    const actionsList: PaletteItem[] = [
      { id: "act:agent", label: "New agent", group: "Actions", onSelect: () => { fireCanvas("create-center"); } },
      { id: "act:fit", label: "Fit everything", group: "Actions", onSelect: () => { fireCanvas("fit"); } },
      { id: "act:tidy", label: "Tidy up", group: "Actions", onSelect: tidy },
    ];
    return [...jump, ...ports, ...actionsList];
  }, [data.blocks, tidy]);

  if (data.isPending) return <LoadingState label="Loading your workspace…" skeleton />;
  if (data.isError) return <ErrorState error={data.error} title="Could not load the workspace" onRetry={data.refetch} />;

  const empty = data.blocks.length === 0;
  const closeCreate = (): void => {
    setCreating(null);
  };
  // A new block goes to the click spot, or to the nearest free slot when something already sits there (never on top of another block).
  const place = (key: BlockKey, at: { x: number; y: number }, kind: "agent" | "environment"): void => {
    const store = workspaceStore();
    const stored = store.getSnapshot().blocks;
    const boxes = data.blocks.flatMap((b) => {
      const p = stored[b.key];
      return p ? [{ ...p, ...estimateSize(b) }] : [];
    });
    const slot = findFreeSlot(boxes, DEFAULT_SIZE[kind], at);
    store.setBlockPosition(key, { x: Math.round(slot.x), y: Math.round(slot.y) });
  };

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
            disabled={sync.stale}
          />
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
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-[var(--nx-radius-lg)] border border-[var(--nx-line)]">
          <WorkspaceCanvas
            blocks={data.blocks}
            allFetched={data.allFetched}
            onRequestCreate={openCreate}
            connections={data.connections}
            connectionsDisabled={sync.stale}
            onConnectRequest={(d) => {
              setOpenConn(null);
              setDraft(d);
            }}
            onOpenConnection={(key, opts) => {
              setDraft(null);
              setOpenConn({ key, focusRemove: opts?.focusRemove ?? false });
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
          {empty ? (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-4" style={{ zIndex: "var(--nx-z-panel)" }}>
              <FirstRun
                onCreateAgent={() => {
                  setCreating({ kind: "agent", at: { x: 0, y: 0 } });
                }}
                onCreateMachine={() => {
                  setCreating({ kind: "environment", at: { x: DEFAULT_SIZE.agent.w + 280, y: 0 } });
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
      <EditDialog agentId={null} creating={creating?.kind === "agent"} onClose={closeCreate} onCreated={(a) => { if (creating) place(agentKey(a.id), creating.at, "agent"); }} />
      <CreateEnvironmentDialog open={creating?.kind === "environment"} templates={templates.data ?? []} onClose={closeCreate} onCreated={(e) => { if (creating) place(environmentKey(e.id), creating.at, "environment"); }} />
      <ManualResourceDialog open={creating?.kind === "resource"} environments={environments.data ?? []} onClose={closeCreate} />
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
          setDraft(d);
        }}
        onClose={() => {
          setKbSource(null);
        }}
      />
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
