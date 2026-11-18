import type { ApprovalRequest } from "@nexus/contracts";
import { annotationLabel } from "./model/annotations";
import type { Annotation } from "./model/arrangement-schema";
import { useRef, useState, type KeyboardEvent } from "react";
import { CloseIcon } from "../../shared/ui/icons";
import { StatusMark } from "../../shared/ui/status-mark";
import type { ConnectSource } from "./panels/connect-combobox";
import type { Connection } from "./model/bundles";
import type { Block } from "./model/types";
import { MachineControls } from "./nodes/machine-controls";

export interface OutlineProps {
  readonly blocks: readonly Block[];
  readonly connections: readonly Connection[];
  /** Pending approvals only. */
  readonly approvals: readonly ApprovalRequest[];
  /** The person's own notes and drawings (listed after the blocks; deleting one changes nothing in the system). */
  readonly annotations?: readonly Annotation[];
  readonly onRemoveAnnotation?: (id: string) => void;
  readonly stale: boolean;
  readonly onJump: (key: string) => void;
  readonly onOpen: (block: Block) => void;
  readonly onConnect: (source: ConnectSource) => void;
  readonly onOpenConnection: (key: string, opts?: { focusRemove?: boolean }) => void;
  readonly onReviewApproval: (target: { kind: "agent" | "resource"; id: string }) => void;
  readonly onDelete: (block: Block) => void;
  readonly onClose: () => void;
}

const KIND_LABEL: Record<Block["kind"], string> = { agent: "Agent", environment: "Machine", resource: "Resource" };

function Btn({ label, onClick, disabled = false }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="nx-machine-action" disabled={disabled} onClick={onClick}>
      {label}
    </button>
  );
}

/**
 * The workspace outline (FR-025, FR-029): the same blocks, ports, lines and pending approvals as the canvas, as a tree a keyboard or a
 * screen reader can walk — with every action the canvas offers. It is derived from the same data, so it is always in sync.
 */
export function WorkspaceOutline(p: OutlineProps) {
  const root = useRef<HTMLUListElement>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string): void => {
    setCollapsed((c) => {
      const n = new Set(c);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  };

  const items = (): HTMLElement[] => [...(root.current?.querySelectorAll<HTMLElement>("[role='treeitem']") ?? [])];
  const onKeyDown = (e: KeyboardEvent<HTMLUListElement>): void => {
    const target = (e.target as HTMLElement).closest<HTMLElement>("[role='treeitem']");
    if (!target || (e.target as HTMLElement).closest("button, a, input, select, textarea")) return;
    const all = items();
    const i = all.indexOf(target);
    const focus = (el: HTMLElement | undefined): void => {
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    if (e.key === "ArrowDown") focus(all[i + 1]);
    else if (e.key === "ArrowUp") focus(all[i - 1]);
    else if (e.key === "Home") focus(all[0]);
    else if (e.key === "End") focus(all[all.length - 1]);
    else if (e.key === "ArrowRight" && target.getAttribute("aria-expanded") === "false") {
      e.preventDefault();
      toggle(target.dataset["outlineId"] ?? "");
    } else if (e.key === "ArrowRight") focus(all[i + 1]?.getAttribute("aria-level") === String(Number(target.getAttribute("aria-level")) + 1) ? all[i + 1] : undefined);
    else if (e.key === "ArrowLeft" && target.getAttribute("aria-expanded") === "true") {
      e.preventDefault();
      toggle(target.dataset["outlineId"] ?? "");
    } else if (e.key === "Enter" && target.dataset["jump"]) {
      e.preventDefault();
      p.onJump(target.dataset["jump"]);
    }
  };

  const approvalsOf = (b: Block): ApprovalRequest[] =>
    p.approvals.filter((a) => (b.kind === "agent" ? a.agent.id === b.id : b.kind === "resource" ? a.resource?.id === b.id : b.ports.some((port) => port.resourceId === a.resource?.id)));

  return (
    <aside className="nx-outline" aria-label="Workspace outline" data-testid="workspace-outline">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[length:var(--nx-text-lg)]">Outline</h2>
        <button type="button" className="nx-icon-button" aria-label="Close outline" onClick={p.onClose}>
          <CloseIcon />
        </button>
      </div>
      {p.blocks.length === 0 ? <p className="text-sm text-[var(--nx-ink-2)]">Nothing here yet.</p> : null}
      <ul ref={root} role="tree" aria-label="Workspace outline" className="nx-outline-tree" onKeyDown={onKeyDown}>
        {p.blocks.map((b, index) => {
          const id = b.key;
          const conns = b.kind === "agent" ? p.connections.filter((c) => c.agentId === b.id) : [];
          const approvals = approvalsOf(b);
          const ports = b.kind === "environment" ? b.ports : [];
          const hasChildren = conns.length + approvals.length + ports.length > 0;
          const open = hasChildren && !collapsed.has(id);
          return (
            <li key={id} role="none">
              <div
                role="treeitem"
                tabIndex={index === 0 ? 0 : -1}
                aria-level={1}
                aria-expanded={hasChildren ? open : undefined}
                aria-label={b.a11yLabel}
                data-outline-id={id}
                data-jump={b.key}
                data-testid="outline-item"
                className="nx-outline-row"
              >
                <span className="nx-outline-name"><span className="sr-only">{KIND_LABEL[b.kind]}: </span>{b.name}</span>
                <StatusMark domain={b.kind} value={b.status} size="sm" />
                <span className="nx-outline-actions">
                  <Btn label={`Open ${b.name}`} onClick={() => { p.onOpen(b); }} />
                  <Btn label={`Show ${b.name} on the canvas`} onClick={() => { p.onJump(b.key); }} />
                  {b.kind === "agent" ? <Btn label={`Connect ${b.name}…`} disabled={p.stale} onClick={() => { p.onConnect({ kind: "agent", agentId: b.id }); }} /> : <Btn label={`Give an agent access to ${b.name}…`} disabled={p.stale} onClick={() => { p.onConnect({ kind: "target", targetKey: b.key }); }} />}
                  {b.kind !== "resource" || b.originKind === "manual" ? <Btn label={`Delete ${b.name}…`} onClick={() => { p.onDelete(b); }} /> : null}
                </span>
                {b.kind === "environment" ? <MachineControls block={b} compact /> : null}
              </div>
              {open ? (
                <ul role="group">
                  {ports.map((port) => (
                    <li key={port.resourceId} role="none">
                      <div role="treeitem" tabIndex={-1} aria-level={2} aria-label={port.a11yLabel} data-jump={b.key} className="nx-outline-row" data-testid="outline-item">
                        <span className="nx-outline-name">{port.name}</span>
                        <StatusMark domain="resource" value={port.status} size="sm" />
                        <span className="nx-outline-actions">
                          <Btn label={`Give an agent access to ${port.name}…`} disabled={p.stale} onClick={() => { p.onConnect({ kind: "target", targetKey: b.key, focusResourceId: port.resourceId }); }} />
                        </span>
                      </div>
                    </li>
                  ))}
                  {conns.map((c) => (
                    <li key={c.key} role="none">
                      <div role="treeitem" tabIndex={-1} aria-level={2} aria-label={c.a11yLabel} className="nx-outline-row" data-testid="outline-item" data-connection={c.key}>
                        <span className="nx-outline-name">{c.a11yLabel}</span>
                        <span className="nx-outline-actions">
                          <Btn label="Change access" disabled={p.stale} onClick={() => { p.onOpenConnection(c.key); }} />
                          <Btn label="Remove access" disabled={p.stale} onClick={() => { p.onOpenConnection(c.key, { focusRemove: true }); }} />
                        </span>
                      </div>
                    </li>
                  ))}
                  {approvals.map((a) => (
                    <li key={a.id} role="none">
                      <div role="treeitem" tabIndex={-1} aria-level={2} aria-label={`Approval needed: ${a.operation} by ${a.agent.name}`} className="nx-outline-row" data-testid="outline-item">
                        <span className="nx-outline-name">Approval needed: {a.operation} by {a.agent.name}</span>
                        <span className="nx-outline-actions">
                          <Btn label="Approve or reject…" onClick={() => { p.onReviewApproval(b.kind === "agent" ? { kind: "agent", id: b.id } : { kind: "resource", id: a.resource?.id ?? b.id }); }} />
                        </span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
        {(p.annotations ?? []).map((a) => (
          <li key={a.id} role="none">
            <div role="treeitem" tabIndex={-1} aria-level={1} aria-label={annotationLabel(a)} className="nx-outline-row" data-testid="outline-item" data-annotation={a.id}>
              <span className="nx-outline-name">{annotationLabel(a)}</span>
              <span className="nx-outline-actions">
                <Btn label={`Delete ${annotationLabel(a)}`} onClick={() => { p.onRemoveAnnotation?.(a.id); }} />
              </span>
            </div>
          </li>
        ))}
      </ul>
    </aside>
  );
}
