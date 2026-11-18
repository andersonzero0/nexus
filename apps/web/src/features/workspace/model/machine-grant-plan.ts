import type { Grant, GrantCreate, GrantPatch, GrantRestrictions } from "@nexus/contracts";
import type { ConnectionMember } from "./bundles";

/**
 * All-or-nothing grants for a whole machine (FR-043, no backend change: FR-034). There is no bulk endpoint, so sections are granted with
 * sequential `POST /grants`; on any failure every grant created in this attempt is withdrawn with a compensating `DELETE`, newest first.
 * If a withdrawal itself fails the result says so truthfully ("still active") — it never claims "Nothing was changed".
 */
export interface GrantApi {
  create(body: GrantCreate): Promise<Grant>;
  patch(id: string, body: GrantPatch): Promise<Grant>;
  revoke(id: string): Promise<void>;
}

export interface PlanSection {
  readonly resourceId: string;
  readonly resourceName: string;
  readonly capabilities: readonly string[];
  readonly restrictions?: GrantRestrictions | undefined;
}

export interface StillActive {
  readonly grantId: string;
  readonly resourceId: string;
  readonly resourceName: string;
}

export type ApplyResult =
  | { readonly ok: true; readonly created: readonly Grant[] }
  /** Refused; everything created in this attempt was withdrawn: nothing changed. */
  | { readonly ok: false; readonly kind: "refused"; readonly failed: { readonly resourceId: string; readonly resourceName: string }; readonly reason: string }
  /** Refused and at least one withdrawal failed: those grants are still active. */
  | { readonly ok: false; readonly kind: "compensation_failed"; readonly failed: { readonly resourceId: string; readonly resourceName: string }; readonly reason: string; readonly stillActive: readonly StillActive[]; readonly compensationReason: string };

const reasonOf = (e: unknown): string => (e instanceof Error ? e.message : "unknown error");

export async function applyBundle(api: GrantApi, agentId: string, sections: readonly PlanSection[]): Promise<ApplyResult> {
  const created: Array<{ grant: Grant; section: PlanSection }> = [];
  for (const section of sections) {
    try {
      const grant = await api.create({ agentId, targetKind: "resource", resourceId: section.resourceId, capabilities: [...section.capabilities], ...(section.restrictions ? { restrictions: section.restrictions } : {}) });
      created.push({ grant, section });
    } catch (e) {
      const failed = { resourceId: section.resourceId, resourceName: section.resourceName };
      const reason = reasonOf(e);
      const stillActive: StillActive[] = [];
      let compensationReason = "";
      for (const c of [...created].reverse()) {
        try {
          await api.revoke(c.grant.id);
        } catch (undoErr) {
          stillActive.push({ grantId: c.grant.id, resourceId: c.section.resourceId, resourceName: c.section.resourceName });
          compensationReason = reasonOf(undoErr);
        }
      }
      return stillActive.length === 0 ? { ok: false, kind: "refused", failed, reason } : { ok: false, kind: "compensation_failed", failed, reason, stillActive, compensationReason };
    }
  }
  return { ok: true, created: created.map((c) => c.grant) };
}

/** Difference between a bundle's current members and the sections the person wants now. */
export interface BundleDiff {
  readonly add: readonly PlanSection[];
  readonly change: ReadonlyArray<{ readonly grantId: string; readonly resourceName: string; readonly capabilities: readonly string[]; readonly restrictions?: GrantRestrictions | undefined }>;
  readonly remove: ReadonlyArray<{ readonly grantId: string; readonly resourceName: string }>;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x) => b.includes(x));

export function diffBundle(existing: readonly ConnectionMember[], desired: readonly PlanSection[]): BundleDiff {
  const add: PlanSection[] = [];
  const change: Array<BundleDiff["change"][number]> = [];
  for (const d of desired) {
    const current = existing.find((m) => m.resourceId === d.resourceId);
    if (!current) add.push(d);
    else if (!sameSet(current.capabilities, d.capabilities) || JSON.stringify(current.restrictions) !== JSON.stringify(d.restrictions ?? {})) change.push({ grantId: current.grantId, resourceName: d.resourceName, capabilities: d.capabilities, restrictions: d.restrictions });
  }
  const remove = existing.filter((m) => !desired.some((d) => d.resourceId === m.resourceId)).map((m) => ({ grantId: m.grantId, resourceName: m.resourceName }));
  return { add, change, remove };
}

export type ChangeResult = { readonly ok: true } | { readonly ok: false; readonly kind: "refused" | "compensation_failed" | "partial"; readonly message: string; readonly stillActive?: readonly StillActive[] };

/** Additions follow the all-or-nothing rule above; changes and removals are applied after they succeed, one by one, and any failure is reported. */
export async function applyBundleChange(api: GrantApi, agentId: string, diff: BundleDiff): Promise<ChangeResult> {
  if (diff.add.length > 0) {
    const added = await applyBundle(api, agentId, diff.add);
    if (!added.ok) return { ok: false, kind: added.kind, message: added.reason, ...(added.kind === "compensation_failed" ? { stillActive: added.stillActive } : {}) };
  }
  for (const c of diff.change) {
    try {
      await api.patch(c.grantId, { capabilities: [...c.capabilities], restrictions: c.restrictions ?? {} });
    } catch (e) {
      return { ok: false, kind: "partial", message: `Could not change access to ${c.resourceName}: ${reasonOf(e)}` };
    }
  }
  for (const r of diff.remove) {
    try {
      await api.revoke(r.grantId);
    } catch (e) {
      return { ok: false, kind: "partial", message: `Could not remove access to ${r.resourceName}: ${reasonOf(e)}` };
    }
  }
  return { ok: true };
}

/** "Remove all access": revoke every member; the ones that fail are listed (they stay active and stay drawn). */
export async function removeAll(api: GrantApi, members: readonly ConnectionMember[]): Promise<{ readonly removed: readonly ConnectionMember[]; readonly failed: ReadonlyArray<{ member: ConnectionMember; reason: string }> }> {
  const removed: ConnectionMember[] = [];
  const failed: Array<{ member: ConnectionMember; reason: string }> = [];
  for (const m of members) {
    try {
      await api.revoke(m.grantId);
      removed.push(m);
    } catch (e) {
      failed.push({ member: m, reason: reasonOf(e) });
    }
  }
  return { removed, failed };
}

/** Undo: the same grants are created again (new audited grants, same capabilities and limits). */
export const sectionsFromMembers = (members: readonly ConnectionMember[]): PlanSection[] => members.map((m) => ({ resourceId: m.resourceId, resourceName: m.resourceName, capabilities: m.capabilities, restrictions: m.restrictions }));
