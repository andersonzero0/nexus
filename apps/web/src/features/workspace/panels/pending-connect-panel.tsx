import { Button } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAnnounce } from "../../../shared/a11y/announcer";
import { celebrate } from "../../../shared/personality/celebrate";
import { useEnvironment, useEnvironmentTemplates } from "../../environments/api";
import { restrictionsFromForm } from "../../permissions/grant-model";
import type { WorkspaceData } from "../data/use-workspace-data";
import { verbOf } from "../model/bundles";
import { explainServerError } from "../model/connection-rules";
import { applyBundle, type PlanSection } from "../model/machine-grant-plan";
import type { EnvironmentBlock } from "../model/types";
import { PanelShell } from "./connect-panel";
import { MachineSections, initialSection, type SectionState } from "./machine-sections";
import { useGrantApi } from "./use-grant-api";

/**
 * A line dropped on empty space created a machine (FR-050). While the machine is `creating` / `starting`, its resources do not exist
 * yet, so the choices are made on what its template exposes and HELD here. Once the machine is running and those resources are
 * available they are granted all-or-nothing (the same planner as a normal connect). If the machine fails, or the person cancels,
 * nothing is granted and nothing is left over (data-model §2.8). The line is drawn only from server data, after the grants exist.
 */
export function PendingConnectPanel({ agentId, environmentId, data, stale, onClose }: { agentId: string; environmentId: string; data: WorkspaceData; stale: boolean; onClose: () => void }) {
  const api = useGrantApi();
  const { polite } = useAnnounce();
  const detail = useEnvironment(environmentId);
  const templates = useEnvironmentTemplates();
  const agent = data.agents.find((a) => a.id === agentId);
  const block = data.blocks.find((b): b is EnvironmentBlock => b.key === `env:${environmentId}` && b.kind === "environment");
  const template = (templates.data ?? []).find((t) => t.id === detail.data?.templateId);

  const initial = useMemo<SectionState[]>(
    () => (template?.manifest.exposes ?? []).map((e, i) => initialSection({ resourceId: `expose:${String(i)}`, resourceName: e.name, type: e.type, exposed: e.capabilities })),
    [template?.id],
  );
  const [sections, setSections] = useState<SectionState[]>(initial);
  useEffect(() => {
    setSections(initial);
  }, [initial]);
  const [held, setHeld] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const applying = useRef(false);

  const status = block?.status;
  const failed = status === "failed" || (block === undefined && data.allFetched);
  const chosen = sections.filter((s) => s.caps.size > 0);

  useEffect(() => {
    if (!held || !block || !agent || applying.current || status !== "running") return;
    // every chosen part must exist and be available before anything is granted
    const targets = chosen.map((s) => ({ s, port: block.ports.find((p) => p.type === s.type) }));
    if (targets.some((t) => !t.port || t.port.status !== "available")) return;
    applying.current = true;
    const plan: PlanSection[] = targets.map(({ s, port }) => {
      const restrictions = restrictionsFromForm(s.type, s.form);
      return { resourceId: (port as { resourceId: string }).resourceId, resourceName: (port as { name: string }).name, capabilities: [...s.caps], ...(restrictions ? { restrictions } : {}) };
    });
    void applyBundle(api, agent.id, plan).then((result) => {
      applying.current = false;
      if (result.ok) {
        polite(`${agent.name} can now use ${block.name}: ${[...new Set(plan.flatMap((p) => p.capabilities.map(verbOf)))].join(", ")}`);
        celebrate("access");
        onClose();
        return;
      }
      setHeld(false);
      setError(`${agent.name} was not given access to ${block.name}: ${result.failed.resourceName} — ${explainServerError(new Error(result.reason), { agent: agent.name, resource: result.failed.resourceName })}. ${result.kind === "refused" ? "Nothing was changed." : "Some access could not be withdrawn; remove it from the line."}`);
    });
  }, [held, block, agent, status, chosen, api, polite, onClose]);

  const title = `Give ${agent?.name ?? "the agent"} access to the new machine`;
  if (failed) {
    return (
      <PanelShell title={title} testId="connect-panel" onClose={onClose}>
        <p role="alert" data-testid="pending-connect-failed">
          {block?.status === "failed" ? `${block.name} could not start${block.statusReason ? `: ${block.statusReason}` : ""}.` : "The new machine was removed."} {agent?.name ?? "The agent"} was not given access. You can retry or edit the machine on the canvas.
        </p>
        <div className="flex justify-end"><Button variant="secondary" onPress={onClose}>Close</Button></div>
      </PanelShell>
    );
  }
  return (
    <PanelShell title={title} testId="connect-panel" onClose={onClose}>
      <p className="text-sm text-[var(--nx-ink-2)]" data-testid="pending-connect-note">
        {block ? `${block.name} is being prepared.` : "The new machine is being prepared."} {held ? `Access is given as soon as it is running — nothing is granted before that.` : `Choose what ${agent?.name ?? "the agent"} may do once it is running.`}
      </p>
      <MachineSections sections={sections} onChange={(next) => { setSections((all) => all.map((s) => (s.resourceId === next.resourceId ? next : s))); }} />
      {error ? <p role="alert" className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-sm" data-testid="connect-error">{error}</p> : null}
      {stale ? <p className="text-sm text-[var(--nx-status-attention-ink)]">Out of date — reconnecting.</p> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onPress={onClose}>{held ? "Cancel (grant nothing)" : "Cancel"}</Button>
        <Button isDisabled={held || stale || chosen.length === 0 || sections.length === 0} onPress={() => { setError(null); setHeld(true); }}>{held ? "Waiting for the machine…" : "Connect when ready"}</Button>
      </div>
    </PanelShell>
  );
}
