import { access, constants as fsConstants, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, normalize } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { HostFolderConfigSchema, HostTerminalConfigSchema, type HostFolderCreate, type HostOverview, type HostResource, type HostRevokeResult, type HostTerminalCreate } from "@nexus/contracts";
import { ConfinedRoot, ConfinementError, isInsideRoot, uuidv7 } from "@nexus/domain";
import { and, asc, eq, isNull } from "drizzle-orm";
import { notFound, validationFailed } from "../../common/errors.js";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { approvalPolicies, permissionGrants, resources } from "../../infra/db/schema/index.js";
import { AuditService } from "../audit/audit.service.js";
import { ResourceLossService } from "../environments/event-sync.service.js";
import { EventWriterService } from "../executions/event-writer.service.js";
import { LeasesService } from "../leases/leases.service.js";
import { RevocationService } from "../permissions/revocation.service.js";
import { RealtimeService } from "../realtime/realtime.service.js";
import { ResourcesService } from "../resources/resources.service.js";
import { HostBridgeService } from "./host-bridge.service.js";

type Row = typeof resources.$inferSelect;

const FOLDER_CAPABILITIES = { ro: ["host_fs.read"], rw: ["host_fs.read", "host_fs.write", "host_fs.delete"] } as const;

/** Programs that run OTHER programs or arbitrary code: enabling one would make the "restricted" terminal unrestricted (FR-031). */
const WRAPPERS = new Set([
  // shells and privilege/launch wrappers
  "sh", "bash", "dash", "zsh", "fish", "ksh", "csh", "tcsh", "ash", "busybox", "env", "xargs", "sudo", "su", "doas", "pkexec", "nohup", "setsid", "timeout", "nice", "ionice", "chroot", "unshare", "nsenter", "script", "watch", "eval", "exec", "command",
  "flock", "stdbuf", "taskset", "chrt", "setarch", "runuser", "systemd-run", "parallel", "expect", "rlwrap", "tmux", "screen", "socat", "nc", "ncat", "netcat", "strace", "ltrace", "gdb", "perf",
  // tools with a built-in "run this command" feature
  "find", "awk", "gawk", "mawk", "nawk", "sed", "ed", "ex", "vi", "vim", "view", "nvim", "emacs", "tar", "cpio", "zip", "make", "gmake", "cmake", "ninja", "ssh", "scp", "sftp", "rsync", "ftp", "less", "more", "man", "pager", "docker", "podman", "kubectl", "mount", "tclsh", "wish",
  // more launchers: dynamic loader, run-parts/time-style runners, embedded interpreters, openers
  "time", "run-parts", "ld.so", "m4", "sqlite3", "sg", "newgrp", "fakeroot", "faketime", "valgrind", "catchsegv", "xdg-open", "java", "Rscript", "pwsh", "gio", "open", "start",
]);
/** Names matched by prefix (`ld-linux-x86-64.so.2`, `ld-2.31.so`, `pwsh-preview`, ...). */
const WRAPPER_PREFIXES = ["ld-linux", "ld-2.", "ld.so", "pwsh"];
/**
 * Programs that only read or print and take plain operands: the ONLY ones that may be enabled without an argument pattern.
 * Everything else needs a pattern, because a deny-list can never list every program that launches another one.
 */
const OPERANDS_ONLY_SAFE = new Set(["ls", "cat", "echo", "pwd", "head", "tail", "wc", "date", "whoami", "id", "uname", "hostname", "sleep", "stat", "du", "df", "file", "basename", "dirname", "realpath", "sort", "uniq", "true", "false", "printf"]);
/** Programs whose own configuration or subcommands can execute code: only usable with an argument pattern that pins the subcommands. */
const NEEDS_PATTERN = new Set(["git", "npm", "npx", "pnpm", "yarn", "pip", "pip3", "cargo", "go", "gradle", "mvn", "dotnet"]);
/** Interpreters can run inline code (`-c`, `-e`): they need an argument pattern that pins what they may be asked to run. */
const INTERPRETERS = /^(python[\d.]*|perl[\d.]*|ruby[\d.]*|node(js)?|php[\d.]*|lua[\d.]*|deno|bun)$/;
/** Pseudo-filesystems that expose other processes' memory/environment. */
const FORBIDDEN_ROOTS = ["/proc", "/sys", "/dev"];

const expandHome = (p: string): string => (p === "~" ? homedir() : p.startsWith("~/") ? `${homedir()}${p.slice(1)}` : p);

/**
 * Host access (US8, FR-031..FR-033). Nothing on the machine is a resource until the user enables it here; every host
 * resource is scoped, audited, and revocable at once. Enabling/revoking only changes `resources` rows (plus the audit
 * record) in one transaction, then pushes the new capability set to the bridge, which holds no authority of its own.
 */
@Injectable()
export class HostService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(CONFIG) private readonly config: NexusConfig,
    @Inject(EventWriterService) private readonly events: EventWriterService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(LeasesService) private readonly leases: LeasesService,
    @Inject(RevocationService) private readonly revocation: RevocationService,
    @Inject(ResourceLossService) private readonly loss: ResourceLossService,
    @Inject(RealtimeService) private readonly realtime: RealtimeService,
    @Inject(HostBridgeService) private readonly bridge: HostBridgeService,
  ) {}

  private async toHost(row: Row): Promise<HostResource | undefined> {
    const summary = await this.resources.summaryFor(row.id);
    if (!summary) return undefined;
    const base = { id: row.id, name: row.name, status: summary.status, capabilities: summary.capabilities, agentCount: summary.agentCount, createdAt: summary.createdAt };
    if (row.type === "host_filesystem") {
      const config = HostFolderConfigSchema.safeParse(row.config);
      return config.success ? { ...base, type: "host_filesystem", config: config.data } : undefined;
    }
    const config = HostTerminalConfigSchema.safeParse(row.config);
    return config.success ? { ...base, type: "host_terminal", config: config.data } : undefined;
  }

  private hostRows(ownerId: string): Promise<Row[]> {
    return this.db.select().from(resources).where(and(eq(resources.ownerId, ownerId), eq(resources.originKind, "host"), isNull(resources.deletedAt))).orderBy(asc(resources.createdAt), asc(resources.id));
  }

  /** `GET /host`: empty on a fresh install (FR-031). */
  async overview(ownerId: string): Promise<HostOverview> {
    const [bridgeStatus, rows] = await Promise.all([this.bridge.probe(), this.hostRows(ownerId)]);
    const capabilities = (await Promise.all(rows.map((r) => this.toHost(r)))).filter((c): c is HostResource => c !== undefined);
    return { bridgeStatus, capabilities };
  }

  // ---- validation -------------------------------------------------------------------------------------------

  /** The data directory holds the master key and the bridge/runtime tokens: no host capability may reach it. */
  private async assertNotNexusData(real: string, path: (string | number)[]): Promise<void> {
    let data: string;
    try {
      data = await realpath(this.config.dataDir);
    } catch {
      return;
    }
    if (isInsideRoot(data, real) || isInsideRoot(real, data)) {
      throw validationFailed([{ path, message: "this location contains (or is inside) NEXUS's own data directory, which holds its keys and tokens" }]);
    }
  }

  private async canonicalDirectory(raw: string, path: (string | number)[]): Promise<string> {
    const expanded = expandHome(raw.trim());
    let real: string;
    try {
      real = (await ConfinedRoot.open(expanded)).real;
    } catch (e) {
      if (e instanceof ConfinementError) {
        const message = e.code === "HOST_NOT_FOUND" ? "this folder does not exist on this machine" : e.code === "HOST_NOT_A_DIRECTORY" ? "this is not a folder" : e.code === "HOST_PATH_OUTSIDE_ROOT" ? "use an absolute path (or one starting with ~/)" : "this folder cannot be used";
        throw validationFailed([{ path, message }]);
      }
      throw e;
    }
    if (real === "/") throw validationFailed([{ path, message: "the whole filesystem cannot be enabled; pick a specific folder" }]);
    if (FORBIDDEN_ROOTS.some((f) => isInsideRoot(f, real))) throw validationFailed([{ path, message: "system pseudo-folders (/proc, /sys, /dev) cannot be enabled" }]);
    await this.assertNotNexusData(real, path);
    return real;
  }

  private async validateCommand(c: { path: string; argsPattern?: string | undefined }, index: number): Promise<void> {
    const path = ["allowedCommands", index, "path"];
    if (normalize(c.path) !== c.path || c.path.endsWith("/")) throw validationFailed([{ path, message: "use the plain absolute path of the program (no .., //, or trailing /)" }]);
    let real: string;
    try {
      real = await realpath(c.path);
      if (!(await stat(real)).isFile()) throw new Error("not a file");
      await access(real, fsConstants.X_OK);
    } catch {
      throw validationFailed([{ path, message: "this program does not exist on this machine or is not executable" }]);
    }
    for (const name of new Set([basename(c.path), basename(real)])) {
      if (WRAPPERS.has(name) || WRAPPER_PREFIXES.some((p) => name.startsWith(p))) throw validationFailed([{ path, message: `${name} can run any other program, so it cannot be enabled in a restricted terminal` }]);
      if (c.argsPattern === undefined && !OPERANDS_ONLY_SAFE.has(name)) throw validationFailed([{ path, message: `${name} can only be enabled with an argument pattern that pins what it may be asked to do (only plain read/print programs such as ls or cat may run without one)` }]);
      if ((INTERPRETERS.test(name) || NEEDS_PATTERN.has(name)) && c.argsPattern === undefined) throw validationFailed([{ path, message: `${name} can run arbitrary code; enable it only with an argument pattern that pins the subcommands or scripts it may run` }]);
    }
    if (c.argsPattern !== undefined) {
      try {
        new RegExp(`^(?:${c.argsPattern})$`);
      } catch {
        throw validationFailed([{ path: ["allowedCommands", index, "argsPattern"], message: "not a valid regular expression" }]);
      }
    }
  }

  // ---- enable -----------------------------------------------------------------------------------------------

  private async afterEnable(id: string): Promise<HostResource> {
    // The row starts `disconnected`; it becomes `available` only once the bridge actually holds it.
    try {
      await this.bridge.sync();
      await this.db.update(resources).set({ status: "available", updatedAt: new Date() }).where(and(eq(resources.id, id), isNull(resources.deletedAt)));
    } catch {
      // stays disconnected; the periodic sync marks it available once the bridge is reachable
    }
    const row = (await this.db.select().from(resources).where(eq(resources.id, id)).limit(1))[0];
    const host = row ? await this.toHost(row) : undefined;
    const summary = await this.resources.summaryFor(id);
    if (!host || !summary) throw new Error("host resource vanished after creation");
    this.realtime.publish("resources", { type: "resource.changed", resource: summary });
    return host;
  }

  /** `POST /host/folders` */
  async enableFolder(ownerId: string, body: HostFolderCreate): Promise<HostResource> {
    const real = await this.canonicalDirectory(body.path, ["path"]);
    const id = uuidv7();
    const capabilities = [...FOLDER_CAPABILITIES[body.mode]];
    await this.db.transaction(async (tx) => {
      await tx.insert(resources).values({ id, ownerId, type: "host_filesystem", originKind: "host", originId: null, name: body.name, status: "disconnected", exclusive: false, capabilities, config: { root: real, mode: body.mode } });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "host_capability.enabled", targetKind: "resource", targetId: id, outcome: "success", details: { type: "host_filesystem", name: body.name, root: real, mode: body.mode, capabilities } }, tx);
    });
    return this.afterEnable(id);
  }

  /** `POST /host/terminal`: approval policy seeded with `requires_approval = true` (FR-040). */
  async enableTerminal(ownerId: string, body: HostTerminalCreate): Promise<HostResource> {
    for (const [i, c] of body.allowedCommands.entries()) await this.validateCommand(c, i);
    const cwds: string[] = [];
    for (const [i, c] of body.allowedCwds.entries()) cwds.push(await this.canonicalDirectory(c, ["allowedCwds", i]));
    const id = uuidv7();
    const config = { allowedCommands: body.allowedCommands, allowedCwds: [...new Set(cwds)], timeoutS: body.timeoutS };
    await this.db.transaction(async (tx) => {
      await tx.insert(resources).values({ id, ownerId, type: "host_terminal", originKind: "host", originId: null, name: body.name, status: "disconnected", exclusive: false, capabilities: ["host_terminal.exec"], config });
      await tx.insert(approvalPolicies).values({ id: uuidv7(), ownerId, resourceType: null, resourceId: id, capabilityKey: "host_terminal.exec", requiresApproval: true, expiryS: null, isDefault: false });
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "host_capability.enabled", targetKind: "resource", targetId: id, outcome: "success", details: { type: "host_terminal", name: body.name, ...config } }, tx);
    });
    return this.afterEnable(id);
  }

  // ---- revoke -----------------------------------------------------------------------------------------------

  /**
   * `DELETE /host/:resourceId`: immediate revocation (FR-033, US8-AS4). The resource is soft-deleted and every grant on it
   * revoked in one transaction (the very next gateway call is denied), operations still running are aborted, and the
   * bridge's capability set is replaced before this call returns.
   */
  async revoke(ownerId: string, id: string): Promise<HostRevokeResult> {
    const row = (await this.db.select().from(resources).where(and(eq(resources.id, id), eq(resources.ownerId, ownerId), eq(resources.originKind, "host"), isNull(resources.deletedAt))).limit(1))[0];
    if (!row) throw notFound("Host capability");
    const affected = await this.resources.affectedByResource(id);
    await this.events.run(async (ctx) => {
      await ctx.tx.update(resources).set({ deletedAt: new Date(), status: "unavailable", updatedAt: new Date() }).where(and(eq(resources.id, id), isNull(resources.deletedAt)));
      await this.loss.onResourcesLost(ctx, { environmentId: "", resourceIds: [id], reason: "The host capability was revoked" });
      await this.leases.releaseForResources(ctx, [id]);
      for (const grant of await this.resources.activeGrantsOn(ctx.tx, [id])) {
        await ctx.tx.update(permissionGrants).set({ revokedAt: new Date(), revokedBy: "user" }).where(eq(permissionGrants.id, grant.id));
        await this.audit.record({ actorKind: "user", actorId: ownerId, action: "grant.revoked", targetKind: "grant", targetId: grant.id, outcome: "success", details: { reason: "host capability revoked", resourceId: id, agentId: grant.agentId, capabilities: grant.capabilities } }, ctx.tx);
        await this.revocation.propagate(ctx, { id: grant.id, agentId: grant.agentId, resourceId: id, toolId: null });
      }
      await ctx.tx.delete(approvalPolicies).where(eq(approvalPolicies.resourceId, id));
      await this.audit.record({ actorKind: "user", actorId: ownerId, action: "host_capability.revoked", targetKind: "resource", targetId: id, outcome: "success", details: { name: row.name, type: row.type, agentsLosingAccess: affected.agents.map((a) => a.id), ...(affected.executions.length > 0 ? { affectedExecutions: affected.executions.map((e) => e.id) } : {}) } }, ctx.tx);
      ctx.afterCommit(() => {
        this.realtime.publish("resources", { type: "resource.removed", resourceId: id });
      });
    });
    try {
      await this.bridge.sync();
    } catch {
      // The bridge is unreachable, so it cannot serve anything; it starts empty and the next sync pushes the current set.
    }
    return { agentsLosingAccess: affected.agents };
  }
}
