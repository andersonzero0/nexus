import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Health, HostOverview, HostResource, HostRevokeResult, ResourceSummary } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHostBridge, type RunningBridge } from "../../../host-bridge/src/runtime.js";
import { HostSyncService } from "../../src/modules/host/host-sync.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { createAgent, loggedInClient, scriptedProvider } from "../helpers/scenario.js";

/** US8 REST surface (T241, T243): nothing by default, scoped enablement, immediate revocation, audit, bridge sync. */
let h: Harness;
let c: TestApiClient;
let bridge: RunningBridge;
let outer: string;
let share: string;
let work: string;
let agentId: string;

const problem = (body: unknown): { code: string; issues?: Array<{ path: Array<string | number>; message: string }> } => body as never;
const audit = async (action: string): Promise<number> => (await h.sql.query("SELECT 1 FROM nexus.audit_records WHERE action = $1", [action])).rowCount ?? 0;
const tick = (): Promise<void> => h.app.get(HostSyncService).tick();

beforeAll(async () => {
  outer = realpathSync(mkdtempSync(join(tmpdir(), "nexus-host-it-")));
  share = join(outer, "share");
  work = join(outer, "work");
  mkdirSync(share);
  mkdirSync(work);
  writeFileSync(join(share, "a.txt"), "a");
  symlinkSync(share, join(outer, "share-link"));
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  agentId = (await createAgent(c, await scriptedProvider(c), { toolKeys: ["host_fs.read", "host_fs.write", "host_terminal.exec", "clock.now"] })).id;
}, 180_000);
afterAll(async () => {
  await (bridge as RunningBridge | undefined)?.close();
  await (h as Harness | undefined)?.stop();
  rmSync(outer, { recursive: true, force: true });
});

describe("fresh install (FR-031)", () => {
  it("lists no host capability and no host resource; the bridge is not needed", async () => {
    const r = await c.get<HostOverview>("/host");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ bridgeStatus: "disabled", capabilities: [] });
    const resources = await c.get<ResourceSummary[]>("/resources");
    expect(resources.body.filter((x) => x.originKind === "host")).toEqual([]);
    expect((await c.get<Health>("/health")).body.components.hostBridge).toBe("disabled");
  });

  it("requires a session and the CSRF header like every other route", async () => {
    const anon = h.client();
    expect((await anon.get("/host")).status).toBe(401);
    expect((await c.post("/host/folders", { name: "x", path: share, mode: "ro" }, { csrf: false })).status).toBe(403);
  });
});

describe("enabling a folder", () => {
  beforeAll(async () => {
    bridge = await startHostBridge({ dataDir: h.dataDir, socketPath: join(h.dataDir, "run", "host-bridge.sock"), tokenPath: join(h.dataDir, "secrets", "host-bridge.token") });
  });

  it("refuses locations that would expose too much", async () => {
    const bad: Array<[string, string]> = [
      [join(outer, "missing"), "does not exist"],
      [join(share, "a.txt"), "not a folder"],
      ["relative/dir", "absolute"],
      ["/", "whole filesystem"],
      ["/proc", "pseudo-folders"],
      ["/proc/self", "pseudo-folders"],
      [h.dataDir, "own data directory"],
      [join(h.dataDir, "secrets"), "own data directory"],
      [tmpdir(), "own data directory"], // contains the data directory
    ];
    for (const [path, why] of bad) {
      const r = await c.post("/host/folders", { name: "bad", path, mode: "rw" });
      expect(r.status, path).toBe(400);
      expect(problem(r.body).code).toBe("VALIDATION_FAILED");
      expect(JSON.stringify(r.body), path).toContain(why);
    }
    expect((await c.post("/host/folders", { name: "bad", path: share, mode: "rwx" })).status).toBe(400);
    expect((await c.post("/host/folders", { name: "bad", path: share, mode: "ro", extra: 1 })).status).toBe(400);
    expect((await c.get<HostOverview>("/host")).body.capabilities).toEqual([]);
  });

  it("enables a read-only folder (canonicalized), exposing only host_fs.read, audited", async () => {
    const r = await c.post<HostResource>("/host/folders", { name: "Shared notes", path: join(outer, "share-link"), mode: "ro" });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ type: "host_filesystem", name: "Shared notes", status: "available", capabilities: ["host_fs.read"], config: { root: share, mode: "ro" }, agentCount: 0 });
    expect(await audit("host_capability.enabled")).toBe(1);
    expect(bridge.store.ids()).toContain(r.body.id);
  });

  it("enables a read-write folder with write and delete", async () => {
    const r = await c.post<HostResource>("/host/folders", { name: "Workspace", path: work, mode: "rw" });
    expect(r.status).toBe(201);
    expect(r.body.capabilities).toEqual(["host_fs.read", "host_fs.write", "host_fs.delete"]);
  });

  it("lists them, shows the bridge as up, and registers resources with origin host", async () => {
    const o = await c.get<HostOverview>("/host");
    expect(o.body.bridgeStatus).toBe("up");
    expect(o.body.capabilities.map((x) => x.name)).toEqual(["Shared notes", "Workspace"]);
    const resources = (await c.get<ResourceSummary[]>("/resources")).body.filter((x) => x.originKind === "host");
    expect(resources.map((x) => x.type)).toEqual(["host_filesystem", "host_filesystem"]);
    expect((await c.get<Health>("/health")).body.components.hostBridge).toBe("up");
  });

  it("a grant can only carry capabilities the folder exposes (read-only folder: no write)", async () => {
    const ro = (await c.get<HostOverview>("/host")).body.capabilities.find((x) => x.name === "Shared notes");
    const bad = await c.post("/grants", { agentId, targetKind: "resource", resourceId: ro?.id, capabilities: ["host_fs.write"] });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain("does not expose host_fs.write");
    const ok = await c.post("/grants", { agentId, targetKind: "resource", resourceId: ro?.id, capabilities: ["host_fs.read"], restrictions: { paths: ["docs"] } });
    expect(ok.status).toBe(201);
    expect((await c.post("/grants", { agentId, targetKind: "resource", resourceId: ro?.id, capabilities: ["host_fs.read"], restrictions: { paths: ["../x"] } })).status).toBe(400);
  });
});

describe("enabling a restricted terminal", () => {
  const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ name: "Listing", allowedCommands: [{ path: "/usr/bin/ls" }], allowedCwds: [share], timeoutS: 10, ...over });

  it("refuses programs that can run anything, missing programs, and bad directories", async () => {
    const attempts: Array<[Record<string, unknown>, string]> = [
      [body({ allowedCommands: [{ path: "/bin/sh" }] }), "can run any other program"],
      [body({ allowedCommands: [{ path: "/usr/bin/env" }] }), "can run any other program"],
      [body({ allowedCommands: [{ path: "/usr/bin/xargs" }] }), "can run any other program"],
      [body({ allowedCommands: [{ path: "/usr/bin/find" }] }), "can run any other program"],
      [body({ allowedCommands: [{ path: "/usr/bin/tar" }] }), "can run any other program"],
      [body({ allowedCommands: [{ path: "/usr/bin/git" }] }), "argument pattern"],
      [body({ allowedCommands: [{ path: "/usr/bin/grep" }] }), "argument pattern"], // not on the operands-only list: needs a pattern
      [body({ allowedCommands: [{ path: "/usr/bin/time" }] }), "can run any other program"],
      [body({ allowedCommands: [{ path: "/usr/bin/nonexistent-tool" }] }), "does not exist"],
      [body({ allowedCommands: [{ path: "/usr/bin/../bin/ls" }] }), "plain absolute path"],
      [body({ allowedCommands: [{ path: "/usr/bin/ls", argsPattern: "(" }] }), "regular expression"],
      [body({ allowedCwds: ["/"] }), "whole filesystem"],
      [body({ allowedCwds: [join(outer, "missing")] }), "does not exist"],
      [body({ allowedCwds: [h.dataDir] }), "own data directory"],
    ];
    for (const [b, why] of attempts) {
      const r = await c.post("/host/terminal", b);
      expect(r.status, JSON.stringify(b.allowedCommands)).toBe(400);
      expect(JSON.stringify(r.body), why).toContain(why);
    }
    expect((await c.post("/host/terminal", body({ allowedCommands: [{ path: "relative/ls" }] }))).status).toBe(400);
    expect((await c.post("/host/terminal", body({ timeoutS: 9999 }))).status).toBe(400);
    expect((await c.post("/host/terminal", body({ allowedCommands: [] }))).status).toBe(400);
  });

  it("enables it with host_terminal.exec only and seeds an approval policy requiring approval", async () => {
    const r = await c.post<HostResource>("/host/terminal", body());
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ type: "host_terminal", capabilities: ["host_terminal.exec"], status: "available", config: { allowedCommands: [{ path: "/usr/bin/ls" }], allowedCwds: [share], timeoutS: 10 } });
    const rows = (await h.sql.query<{ requires_approval: boolean; capability_key: string }>("SELECT requires_approval, capability_key FROM nexus.approval_policies WHERE resource_id = $1", [r.body.id])).rows;
    expect(rows).toEqual([{ requires_approval: true, capability_key: "host_terminal.exec" }]);
    expect(await audit("host_capability.enabled")).toBe(3);
  });
});

describe("bridge availability", () => {
  it("host resources are disconnected while the bridge is down and refilled when a fresh (empty) bridge returns", async () => {
    const before = (await c.get<HostOverview>("/host")).body.capabilities;
    expect(before.every((x) => x.status === "available")).toBe(true);
    await bridge.close();
    await tick();
    const down = await c.get<HostOverview>("/host");
    expect(down.body.bridgeStatus).toBe("down");
    expect(down.body.capabilities.every((x) => x.status === "disconnected")).toBe(true);
    expect((await c.get<Health>("/health")).body.components.hostBridge).toBe("down");
    bridge = await startHostBridge({ dataDir: h.dataDir, socketPath: join(h.dataDir, "run", "host-bridge.sock"), tokenPath: join(h.dataDir, "secrets", "host-bridge.token") });
    expect(bridge.store.ids()).toEqual([]);
    await tick();
    expect(bridge.store.ids().sort()).toEqual(before.map((x) => x.id).sort());
    expect((await c.get<HostOverview>("/host")).body.capabilities.every((x) => x.status === "available")).toBe(true);
  });
});

describe("revocation (FR-033)", () => {
  it("revokes at once: resource gone, grants revoked, bridge emptied of it, audited, agents listed", async () => {
    const ro = (await c.get<HostOverview>("/host")).body.capabilities.find((x) => x.name === "Shared notes");
    if (!ro) throw new Error("folder missing");
    const r = await c.delete<HostRevokeResult>(`/host/${ro.id}`);
    expect(r.status).toBe(200);
    expect(r.body.agentsLosingAccess.map((a) => a.id)).toEqual([agentId]);
    expect(bridge.store.ids()).not.toContain(ro.id);
    expect((await c.get<HostOverview>("/host")).body.capabilities.map((x) => x.name)).not.toContain("Shared notes");
    const grants = (await h.sql.query<{ revoked_at: string | null }>("SELECT revoked_at FROM nexus.permission_grants WHERE resource_id = $1", [ro.id])).rows;
    expect(grants.length).toBeGreaterThan(0);
    expect(grants.every((g) => g.revoked_at !== null)).toBe(true);
    expect(await audit("host_capability.revoked")).toBe(1);
  });

  it("revoking the terminal also removes its approval policy; unknown or non-host ids are 404", async () => {
    const term = (await c.get<HostOverview>("/host")).body.capabilities.find((x) => x.type === "host_terminal");
    if (!term) throw new Error("terminal missing");
    expect((await c.delete(`/host/${term.id}`)).status).toBe(200);
    expect((await h.sql.query("SELECT 1 FROM nexus.approval_policies WHERE resource_id = $1", [term.id])).rowCount).toBe(0);
    expect((await c.delete(`/host/${term.id}`)).status).toBe(404);
    expect((await c.delete("/host/0190a000-0000-7000-8000-000000000999")).status).toBe(404);
    expect((await c.delete("/host/not-a-uuid")).status).toBe(400);
  });

  it("an emptied host leaves the bridge exposing nothing and not needed again", async () => {
    for (const cap of (await c.get<HostOverview>("/host")).body.capabilities) await c.delete(`/host/${cap.id}`);
    expect(bridge.store.ids()).toEqual([]);
    expect((await c.get<HostOverview>("/host")).body).toEqual({ bridgeStatus: "disabled", capabilities: [] });
  });
});
