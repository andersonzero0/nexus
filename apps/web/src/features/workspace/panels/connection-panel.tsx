import { Button } from "@heroui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAnnounce } from "../../../shared/a11y/announcer";
import { UNDO_MS, useToast } from "../../../shared/ui/toast";
import { GrantFields } from "../../permissions/grant-form";
import { restrictionsFromForm, restrictionsToForm, type RestrictionForm } from "../../permissions/grant-model";
import { useResources } from "../../resources/api";
import type { WorkspaceData } from "../data/use-workspace-data";
import { sectionLabel, verbOf, type Connection } from "../model/bundles";
import { applyBundle, applyBundleChange, diffBundle, removeAll, sectionsFromMembers, type PlanSection } from "../model/machine-grant-plan";
import { PanelShell } from "./connect-panel";
import { useGrantApi } from "./use-grant-api";

interface MemberEdit {
  readonly caps: ReadonlySet<string>;
  readonly form: RestrictionForm;
}

/**
 * "Access: {agent} → {resource}": change what the agent may do per resource, remove one part, or remove everything. Removal needs no extra
 * confirmation (it takes effect on the agent's next action) and is offered as Undo for 8 s, which creates the same grants again.
 */
export function ConnectionPanel({ connectionKey, data, stale, onClose, focusRemove = false }: { connectionKey: string; data: WorkspaceData; stale: boolean; onClose: () => void; focusRemove?: boolean }) {
  const connection: Connection | undefined = data.connections.find((c) => c.key === connectionKey);
  const resources = useResources();
  const api = useGrantApi();
  const { polite, assertive } = useAnnounce();
  const toast = useToast();
  const removeRef = useRef<HTMLButtonElement>(null);
  const summaries = useMemo(() => new Map((resources.data ?? []).map((r) => [r.id, r] as const)), [resources.data]);
  const [edits, setEdits] = useState<Record<string, MemberEdit>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const memberSig = connection ? connection.members.map((m) => `${m.resourceId}:${m.capabilities.join(",")}`).join("|") : "";
  useEffect(() => {
    // re-seed the editor from server data whenever the grants behind this line change
    if (!connection) return;
    setEdits(Object.fromEntries(connection.members.map((m) => [m.resourceId, { caps: new Set(m.capabilities), form: restrictionsToForm(m.restrictions) }])));
  }, [memberSig]);
  useEffect(() => {
    if (focusRemove) removeRef.current?.focus();
  }, [focusRemove, connection === undefined]);

  const agent = data.agents.find((a) => a.id === connection?.agentId)?.name ?? "The agent";
  const targetName = connection ? (data.blocks.find((b) => b.key === connection.targetKey)?.name ?? "this resource") : "this resource";
  const title = `Access: ${agent} → ${targetName}`;

  if (!connection) {
    return (
      <PanelShell title={title} testId="connection-panel" onClose={onClose}>
        <p role="status">This connection no longer exists.</p>
        <div className="flex justify-end"><Button variant="secondary" onPress={onClose}>Close</Button></div>
      </PanelShell>
    );
  }

  const desired = (): PlanSection[] =>
    connection.members.flatMap((m) => {
      const e = edits[m.resourceId];
      if (!e) return [];
      const type = summaries.get(m.resourceId)?.type ?? "desktop";
      const restrictions = restrictionsFromForm(type, e.form);
      return [{ resourceId: m.resourceId, resourceName: m.resourceName, capabilities: [...e.caps], ...(restrictions ? { restrictions } : {}) }];
    });
  const diff = diffBundle(connection.members, desired());
  const dirty = diff.change.length > 0;
  const invalid = connection.members.some((m) => (edits[m.resourceId]?.caps.size ?? 1) === 0);

  const offerUndo = (removedSections: PlanSection[], message: string): void => {
    toast({
      message,
      actionLabel: "Undo",
      durationMs: UNDO_MS,
      onAction: () => {
        void applyBundle(api, connection.agentId, removedSections).then((r) => {
          polite(r.ok ? `${agent}'s access to ${targetName} was restored` : `Could not restore ${agent}'s access to ${targetName}`);
        });
      },
    });
  };

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const result = await applyBundleChange(api, connection.agentId, diff);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      if (result.kind === "compensation_failed") assertive(result.message);
      return;
    }
    polite(`${agent}'s access to ${targetName} changed: ${[...new Set(desired().flatMap((s) => s.capabilities.map(verbOf)))].join(", ")}`);
    onClose();
  };

  const remove = async (members: Connection["members"], all: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    const r = await removeAll(api, members);
    setBusy(false);
    if (r.failed.length > 0) {
      const text = `Could not remove ${agent}'s access to ${r.failed.map((f) => f.member.resourceName).join(", ")} (${r.failed[0]?.reason ?? "unknown error"}). It is still active.`;
      setError(text);
      assertive(text);
    }
    if (r.removed.length > 0) {
      const message = all && r.failed.length === 0 ? `${agent} can no longer use ${targetName}` : `${agent}'s access to ${r.removed.map((m) => m.resourceName).join(", ")} was removed`;
      polite(message);
      offerUndo(sectionsFromMembers(r.removed), message);
    }
    if (r.failed.length === 0 && all) onClose();
  };

  return (
    <PanelShell title={title} testId="connection-panel" onClose={onClose}>
      <p className="text-sm text-[var(--nx-ink-2)]">
        {agent} can use {targetName}. Changes apply the next time {agent} acts; running tasks are not interrupted.
      </p>
      {connection.members.map((m) => {
        const e = edits[m.resourceId];
        const summary = summaries.get(m.resourceId);
        return (
          <section key={m.resourceId} className="nx-card flex flex-col gap-2 p-3" aria-label={`${sectionLabel(m.resourceType)}: ${m.resourceName}`} data-testid="connection-member" data-resource={m.resourceId}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">
                {sectionLabel(m.resourceType)} <span className="font-normal text-[var(--nx-ink-2)]">· {m.resourceName}</span>
              </h3>
              {connection.members.length > 1 ? (
                <Button size="sm" variant="danger-soft" isDisabled={busy || stale} onPress={() => { void remove([m], false); }}>
                  Remove {sectionLabel(m.resourceType)} access
                </Button>
              ) : null}
            </div>
            {e && summary ? (
              <GrantFields
                type={summary.type}
                exposed={summary.capabilities}
                caps={e.caps}
                onToggle={(key) => {
                  const next = new Set(e.caps);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  setEdits({ ...edits, [m.resourceId]: { ...e, caps: next } });
                }}
                form={e.form}
                onForm={(form) => {
                  setEdits({ ...edits, [m.resourceId]: { ...e, form } });
                }}
              />
            ) : null}
            {e && e.caps.size === 0 ? <p className="text-sm text-[var(--nx-status-attention-ink)]">Choose at least one thing {agent} may do, or remove this access.</p> : null}
          </section>
        );
      })}
      {error ? <p role="alert" className="border-l-4 border-[var(--nx-status-danger)] pl-2 text-sm" data-testid="connection-error">{error}</p> : null}
      {stale ? <p className="text-sm text-[var(--nx-status-attention-ink)]">Out of date — reconnecting. Editing is paused until the workspace is up to date.</p> : null}
      <div className="flex flex-wrap justify-between gap-2">
        <Button ref={removeRef} variant="danger-soft" isDisabled={busy || stale} onPress={() => { void remove(connection.members, true); }}>
          Remove all access
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" onPress={onClose}>Close</Button>
          <Button isDisabled={busy || stale || !dirty || invalid} onPress={() => { void save(); }}>Save changes</Button>
        </div>
      </div>
    </PanelShell>
  );
}
