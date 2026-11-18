import type { Grant, GrantCreate } from "@nexus/contracts";
import { describe, expect, it } from "vitest";
import type { ConnectionMember } from "../../src/features/workspace/model/bundles";
import { applyBundle, applyBundleChange, diffBundle, removeAll, sectionsFromMembers, type GrantApi, type PlanSection } from "../../src/features/workspace/model/machine-grant-plan";
import { grant, ids } from "./fixtures";

const sections: PlanSection[] = [
  { resourceId: ids.res(1), resourceName: "Desktop", capabilities: ["desktop.view"] },
  { resourceId: ids.res(2), resourceName: "Browser", capabilities: ["browser.read"] },
  { resourceId: ids.res(3), resourceName: "Files", capabilities: ["fs.read"] },
];

/** In-memory grant API with scripted failures; records the order of calls. */
function fakeApi(opts: { failCreateOn?: number; failRevokeOf?: string[] } = {}) {
  const calls: string[] = []; const active = new Map<string, Grant>(); let n = 0;
  const api: GrantApi = {
    create(body: GrantCreate) {
      calls.push(`POST ${body.resourceId ?? ""}`);
      if (opts.failCreateOn !== undefined && ++n === opts.failCreateOn) return Promise.reject(new Error("refused by server"));
      if (opts.failCreateOn === undefined) n++;
      const g = grant(100 + n, 1, Number(body.resourceId?.slice(-3) ?? 0) - 0x300, [...body.capabilities]);
      active.set(g.id, g); return Promise.resolve(g);
    },
    patch(id, body) { calls.push(`PATCH ${id}`); const g = { ...(active.get(id) as Grant), id: `${id}-new`, capabilities: body.capabilities ?? [] }; active.delete(id); active.set(g.id, g); return Promise.resolve(g); },
    revoke(id) {
      calls.push(`DELETE ${id}`);
      if (opts.failRevokeOf?.includes(id)) return Promise.reject(new Error("server busy"));
      active.delete(id); return Promise.resolve();
    },
  };
  return { api, calls, active };
}

describe("machine grant plan (T064)", () => {
  it("grants every section with sequential POSTs", async () => {
    const f = fakeApi();
    const r = await applyBundle(f.api, ids.agent(1), sections);
    expect(r.ok).toBe(true);
    expect(f.calls).toEqual([`POST ${ids.res(1)}`, `POST ${ids.res(2)}`, `POST ${ids.res(3)}`]);
    expect(f.active.size).toBe(3);
  });

  it("on a failure withdraws everything created in the attempt, newest first, and names the resource and reason", async () => {
    const f = fakeApi({ failCreateOn: 3 });
    const r = await applyBundle(f.api, ids.agent(1), sections);
    expect(r).toMatchObject({ ok: false, kind: "refused", failed: { resourceName: "Files" }, reason: "refused by server" });
    const deletes = f.calls.filter((c) => c.startsWith("DELETE"));
    expect(deletes).toHaveLength(2);
    expect(f.calls.indexOf(deletes[0] as string)).toBeGreaterThan(f.calls.indexOf(`POST ${ids.res(2)}`));
    expect(deletes[0]).toContain(grant(102, 1, 2, []).id); // the second grant (newest) is withdrawn first
    expect(f.active.size).toBe(0);
  });

  it("compensation failure: reports what is still active and never says nothing changed", async () => {
    const newest = grant(102, 1, 2, []).id;
    const f = fakeApi({ failCreateOn: 3, failRevokeOf: [newest] });
    const r = await applyBundle(f.api, ids.agent(1), sections);
    expect(r.ok).toBe(false);
    if (r.ok || r.kind !== "compensation_failed") throw new Error("expected compensation_failed");
    expect(r.stillActive.map((s) => s.resourceName)).toEqual(["Browser"]);
    expect(r.compensationReason).toBe("server busy");
    expect(r.reason).toBe("refused by server");
    expect(f.active.size).toBe(1); // the truth the canvas will draw from the server
  });

  it("diffBundle: add / change / clear", () => {
    const m = (n: number, caps: string[]): ConnectionMember => ({ grantId: `g${String(n)}`, resourceId: ids.res(n), resourceType: "x", resourceName: `R${String(n)}`, resourceStatus: "available", capabilities: caps, restrictions: {} });
    const existing = [m(1, ["desktop.view"]), m(2, ["browser.read"])];
    const d = diffBundle(existing, [{ resourceId: ids.res(1), resourceName: "R1", capabilities: ["desktop.view", "desktop.input"] }, { resourceId: ids.res(3), resourceName: "R3", capabilities: ["fs.read"] }]);
    expect(d.change.map((c) => c.grantId)).toEqual(["g1"]);
    expect(d.add.map((s) => s.resourceId)).toEqual([ids.res(3)]);
    expect(d.remove.map((r) => r.grantId)).toEqual(["g2"]);
    expect(diffBundle(existing, sectionsFromMembers(existing))).toEqual({ add: [], change: [], remove: [] });
  });

  it("applyBundleChange: additions are all-or-nothing; changes and removals are applied after", async () => {
    const f = fakeApi();
    const g1 = grant(1, 1, 1, ["desktop.view"]); f.active.set(g1.id, g1);
    const diff = { add: [sections[1] as PlanSection], change: [{ grantId: g1.id, resourceName: "Desktop", capabilities: ["desktop.view", "desktop.input"] }], remove: [] };
    expect(await applyBundleChange(f.api, ids.agent(1), diff)).toEqual({ ok: true });
    expect(f.calls[0]).toBe(`POST ${ids.res(2)}`);
    expect(f.calls[1]).toBe(`PATCH ${g1.id}`);

    const failing = fakeApi({ failCreateOn: 1 });
    const bad = await applyBundleChange(failing.api, ids.agent(1), { add: [sections[0] as PlanSection], change: [], remove: [] });
    expect(bad).toMatchObject({ ok: false, kind: "refused" });
    expect(failing.calls.some((c) => c.startsWith("PATCH"))).toBe(false);
  });

  it("removeAll revokes every member and lists the failures; undo recreates the same grants", async () => {
    const f = fakeApi({ failRevokeOf: ["g2"] });
    const members: ConnectionMember[] = ["g1", "g2", "g3"].map((id, i) => ({ grantId: id, resourceId: ids.res(i + 1), resourceType: "x", resourceName: `R${String(i + 1)}`, resourceStatus: "available", capabilities: ["a.read"], restrictions: {} }));
    const r = await removeAll(f.api, members);
    expect(r.removed.map((m) => m.grantId)).toEqual(["g1", "g3"]);
    expect(r.failed).toEqual([{ member: members[1], reason: "server busy" }]);
    const undo = await applyBundle(fakeApi().api, ids.agent(1), sectionsFromMembers(r.removed));
    expect(undo.ok && undo.created).toHaveLength(2);
  });
});
