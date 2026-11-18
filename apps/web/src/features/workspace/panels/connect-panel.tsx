import { Button } from "@heroui/react";
import type { ResourceSummary } from "@nexus/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAnnounce } from "../../../shared/a11y/announcer";
import { celebrate } from "../../../shared/personality/celebrate";
import { restrictionsFromForm } from "../../permissions/grant-model";
import { useResources } from "../../resources/api";
import type { WorkspaceData } from "../data/use-workspace-data";
import { verbOf } from "../model/bundles";
import { capabilityHint, explainServerError, preCheckConnection } from "../model/connection-rules";
import { applyBundle, type PlanSection } from "../model/machine-grant-plan";
import type { EnvironmentBlock } from "../model/types";
import { MachineSections, initialSection, type SectionState } from "./machine-sections";
import { useGrantApi } from "./use-grant-api";

/** A line being drawn: the agent, and what it was dropped on (a machine, a port of it, or a standalone resource). Never persisted. */
export interface ConnectDraft {
  readonly agentId: string;
  /** `env:<id>` (whole machine, or a port of it when `focusResourceId` is set) or `res:<id>` (standalone resource). */
  readonly targetKey: string;
  readonly focusResourceId?: string | undefined;
}

/**
 * "Give {agent} access to {resource}": a non-modal popover built on the shared grant fields. Nothing is drawn before the server says
 * `201`; a whole-machine drop is all-or-nothing (machine-grant-plan.ts). The pre-checks only spare a round trip — the server decides.
 */
export function ConnectPanel({ draft, data, stale, onClose, onOpenConnection }: { draft: ConnectDraft; data: WorkspaceData; stale: boolean; onClose: () => void; onOpenConnection: (key: string) => void }) {
  const resources = useResources();
  const api = useGrantApi();
  const { polite, assertive } = useAnnounce();
  const agentSummary = data.agents.find((a) => a.id === draft.agentId);
  const agent = useMemo(() => (agentSummary ? { id: agentSummary.id, name: agentSummary.name, toolKeys: data.agentToolKeys[agentSummary.id] } : undefined), [agentSummary, data.agentToolKeys]);
  const targetBlock = data.blocks.find((b) => b.key === draft.targetKey);
  const machine: EnvironmentBlock | undefined = targetBlock?.kind === "environment" ? targetBlock : undefined;
  const summaries = useMemo(() => new Map((resources.data ?? []).map((r) => [r.id, r] as const)), [resources.data]);

  // sections are built once per draft; later edits live in `sections`
  const initial = useMemo<SectionState[]>(() => {
    if (!agent || !targetBlock) return [];
    const make = (r: Pick<ResourceSummary, "id" | "name" | "type" | "status" | "capabilities">, machineName: string | undefined): SectionState | null => {
      const check = preCheckConnection({ agent, resource: { id: r.id, name: r.name, type: r.type, status: r.status }, machineName, existing: data.connections, tools: data.tools });
      if (!check.ok && check.kind === "already_connected") return null; // already granted: changed in the connection panel
      const base = { resourceId: r.id, resourceName: r.name, type: r.type, exposed: r.capabilities, refusal: check.ok ? undefined : check.message };
      const section = initialSection(base);
      // a drop on a port grants only that port's resource: the others start empty so nothing is granted by surprise
      return draft.focusResourceId && r.id !== draft.focusResourceId ? { ...section, caps: new Set() } : section;
    };
    const rows = machine ? machine.ports.map((p) => summaries.get(p.resourceId)).filter((r): r is ResourceSummary => r !== undefined).map((r) => make(r, machine.name)) : [summaries.get(targetBlock.id)].map((r) => (r ? make(r, undefined) : null));
    return rows.filter((s): s is SectionState => s !== null);
  }, [draft.agentId, draft.targetKey, draft.focusResourceId, summaries.size, Boolean(agent), Boolean(targetBlock)]);
  const [sections, setSections] = useState<SectionState[]>(initial);
  useEffect(() => {
    setSections(initial);
  }, [initial]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const targetName = targetBlock?.name ?? "this resource";
  const targetId = targetBlock?.kind === "resource" ? targetBlock.id : undefined;
  const dropResource = draft.focusResourceId ?? targetId;
  // the pair is (already, or meanwhile) connected: a drop on one resource that has a line, or a machine whose every part has one
  const allExisting =
    Boolean(targetBlock) &&
    (dropResource !== undefined
      ? data.connections.some((c) => c.agentId === draft.agentId && c.members.some((m) => m.resourceId === dropResource))
      : initial.length === 0 && data.connections.some((c) => c.agentId === draft.agentId && c.targetKey === draft.targetKey));

  // the pair got connected meanwhile (another tab, another window): show the existing connection instead
  useEffect(() => {
    if (!allExisting || !targetBlock) return;
    const existing = data.connections.find((c) => c.agentId === draft.agentId && (dropResource !== undefined ? c.members.some((m) => m.resourceId === dropResource) : c.targetKey === draft.targetKey));
    if (existing) onOpenConnection(existing.key);
  }, [allExisting, targetBlock, data.connections, draft.agentId, draft.targetKey, dropResource, onOpenConnection]);

  const chosen = sections.filter((s) => !s.refusal && s.caps.size > 0);
  const title = `Give ${agent?.name ?? "the agent"} access to ${targetName}`;

  const confirm = async (): Promise<void> => {
    if (!agent || chosen.length === 0) return;
    setBusy(true);
    setError(null);
    const plan: PlanSection[] = chosen.map((s) => {
      const restrictions = restrictionsFromForm(s.type, s.form);
      return { resourceId: s.resourceId, resourceName: s.resourceName, capabilities: [...s.caps], ...(restrictions ? { restrictions } : {}) };
    });
    const result = await applyBundle(api, agent.id, plan);
    setBusy(false);
    if (result.ok) {
      const caps = [...new Set(plan.flatMap((s) => s.capabilities.map(verbOf)))].join(", ");
      polite(`${agent.name} can now use ${targetName}: ${caps}`);
      celebrate("access");
      onClose();
      return;
    }
    const reason = explainServerError(new Error(result.reason), { agent: agent.name, resource: result.failed.resourceName });
    if (result.kind === "refused") {
      setError(plan.length > 1 || machine ? `${agent.name} was not given access to ${targetName}: ${result.failed.resourceName} — ${reason}. Nothing was changed.` : `${reason}. Nothing was changed.`);
    } else {
      const kept = result.stillActive.map((s) => s.resourceName).join(", ");
      const text = `Could not withdraw ${agent.name}'s access to ${kept} (${result.compensationReason}). It is still active — remove it from the line.`;
      setError(`${agent.name} was not given access to ${targetName}: ${result.failed.resourceName} — ${reason}. ${text}`);
      assertive(text);
    }
  };

  if (!agent || !targetBlock) {
    return (
      <PanelShell title={title} testId="connect-panel" onClose={onClose}>
        <p role="alert">{agentSummary ? `${targetName} was removed. Nothing was changed.` : "This agent was removed. Nothing was changed."}</p>
        <div className="flex justify-end"><Button variant="secondary" onPress={onClose}>Close</Button></div>
      </PanelShell>
    );
  }

  const hint = capabilityHint(agent.name, chosen.length);
  return (
    <PanelShell title={title} testId="connect-panel" onClose={onClose}>
      {sections.length === 0 ? <p className="text-sm">{agent.name} already uses everything {targetName} offers.</p> : null}
      {machine ? <p className="text-sm text-[var(--nx-ink-2)]">One line gives {agent.name} access to the parts of {machine.name} you choose below. All of them are granted, or none.</p> : null}
      <MachineSections sections={sections} focusResourceId={draft.focusResourceId ?? (machine ? undefined : sections[0]?.resourceId)} onChange={(next) => { setSections((all) => all.map((s) => (s.resourceId === next.resourceId ? next : s))); }} />
      {error ? <p role="alert" className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-sm" data-testid="connect-error">{error}</p> : null}
      {stale ? <p className="text-sm text-[var(--nx-status-attention-ink)]">Out of date — reconnecting. Connecting is paused until the workspace is up to date.</p> : null}
      {hint && sections.some((s) => !s.refusal) ? <p className="text-sm text-[var(--nx-ink-2)]" data-testid="connect-hint">{hint}</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onPress={onClose}>Cancel</Button>
        <Button isDisabled={busy || stale || chosen.length === 0} onPress={() => { void confirm(); }}>Confirm</Button>
      </div>
    </PanelShell>
  );
}

export function PanelShell({ title, testId, onClose, children }: { title: string; testId: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // keyboard users land in the panel; Esc then closes it (and a draft line creates nothing)
    if (ref.current && !ref.current.contains(document.activeElement)) ref.current.focus();
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-modal="false"
      aria-label={title}
      data-testid={testId}
      className="nx-card nx-float-panel"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h2 className="text-[length:var(--nx-text-lg)]">{title}</h2>
      {children}
    </div>
  );
}
