import { Inject, Injectable } from "@nestjs/common";
import { HostFolderConfigSchema, HostTerminalConfigSchema, type ResourceType } from "@nexus/contracts";
import { OPERANDS_ONLY_SAFE_PROGRAMS, authorize, writableOverlap, type ApprovalPolicy, type AuthorizeGrant, type AuthorizeResource } from "@nexus/domain";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { approvalPolicies, permissionGrants, resourceLeases, resources } from "../../infra/db/schema/index.js";
import type { AuthDecision, AuthorizeInput, Authorizer } from "./authorizer.js";

/**
 * Gateway step 7 (T171): feeds `domain/permissions.authorize` with CURRENT state read fresh for every call — the
 * grant, the resource, the user-control lease. Nothing is cached across calls, so a revocation, a status change or a
 * take-control is effective for the very next operation (FR-035, FR-036, SC-007). The decision itself is pure and lives
 * in the domain package; this class only loads facts and maps the verdict onto the gateway's port.
 */
@Injectable()
export class DomainAuthorizer implements Authorizer {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async authorize(i: AuthorizeInput): Promise<AuthDecision> {
    const { tool, execution } = i;
    const db = i.db ?? this.db;
    const resource = i.resourceId ? await this.loadResource(db, i.resourceId, execution.ownerId) : null;
    const grant = tool.kind === "global" ? null : await this.loadGrant(db, execution.agentId, tool.kind === "mcp" ? { toolId: tool.id } : { resourceId: resource?.id ?? null });
    const userControl = resource ? await this.userControls(db, resource.id) : false;

    const decision = authorize({
      tool: { id: tool.id, key: tool.key, kind: tool.kind as "global" | "resource" | "mcp", enabled: tool.enabled, capabilityKey: tool.capabilityKey, resourceType: tool.resourceType as ResourceType | null },
      assigned: i.assigned,
      resource,
      resourceInScope: resource !== null && execution.resourceScope.includes(resource.id),
      grant,
      userControl,
      policies: await this.policies(db, execution.ownerId),
      input: (i.input ?? {}) as Record<string, unknown>,
    });

    // Not decidable from the grant/resource alone: a program that can run project-defined code must not run where an agent
    // can write (it could plant that code first). Checked on every call, with current grants of every agent of the owner.
    if ((decision.kind === "allow" || decision.kind === "require_approval") && tool.key === "host_terminal.exec") {
      const planted = await this.writableProjectDir(db, execution.ownerId, (i.input ?? {}) as Record<string, unknown>);
      if (planted) return { kind: "deny", code: "HOST_COMMAND_NOT_ALLOWED", reason: planted };
    }

    switch (decision.kind) {
      case "allow":
        return decision.grantId ? { kind: "allow", grantId: decision.grantId } : { kind: "allow" };
      case "deny":
        return { kind: "deny", code: decision.code, reason: decision.reason };
      case "hold":
        return { kind: "hold", reason: decision.reason };
      case "require_approval":
        return {
          kind: "require_approval",
          capabilityKey: decision.capabilityKey,
          expiryS: decision.expiryS,
          ...(decision.policyId ? { policyId: decision.policyId } : {}),
          ...(decision.grantId ? { grantId: decision.grantId } : {}),
        };
    }
  }

  /**
   * A denial reason when the command may run code defined in a directory ANY agent of the owner can write. Deny by default:
   * only programs that merely print their operands are exempt (the allowlist of "dangerous" programs can never be complete).
   * The directories checked are the working directory AND every argument resolved against it (`git -C dir`, `--prefix`,
   * `--manifest-path`, ...), each also after resolving links, and the program is identified by its real name too.
   */
  private async writableProjectDir(db: DbOrTx, ownerId: string, input: Record<string, unknown>): Promise<string | undefined> {
    const command = typeof input["command"] === "string" ? input["command"] : "";
    const cwd = typeof input["cwd"] === "string" ? input["cwd"] : "";
    if (command === "" || cwd === "") return undefined;
    const names = new Set([basename(command), basename(await realpath(command).catch(() => command))]);
    if ([...names].every((n) => OPERANDS_ONLY_SAFE_PROGRAMS.has(n))) return undefined;
    const rows = await db
      .select({ config: resources.config, capabilities: resources.capabilities, grantCaps: permissionGrants.capabilities })
      .from(permissionGrants)
      .innerJoin(resources, eq(resources.id, permissionGrants.resourceId))
      .where(and(isNull(permissionGrants.revokedAt), eq(resources.type, "host_filesystem"), eq(resources.ownerId, ownerId), isNull(resources.deletedAt)));
    const writable: string[] = [];
    for (const r of rows) {
      const writes = (c: readonly string[]): boolean => c.includes("host_fs.write") || c.includes("host_fs.delete");
      const cfg = HostFolderConfigSchema.safeParse(r.config);
      if (cfg.success && writes(r.grantCaps) && writes(r.capabilities)) writable.push(cfg.data.root);
    }
    if (writable.length === 0) return undefined;
    const args = Array.isArray(input["args"]) ? input["args"].filter((a): a is string => typeof a === "string") : [];
    // The per-user configuration these programs read (`~/.gitconfig`, `~/.config/…`, `~/.npmrc`, `~/.cargo`): when a writable folder holds it,
    // the agent can plant what they will run no matter where they are started.
    const home = process.env["HOME"] ?? homedir();
    const settings = [join(home, ".gitconfig"), process.env["XDG_CONFIG_HOME"] ?? join(home, ".config"), join(home, ".npmrc"), join(home, ".cargo"), process.env["GIT_CONFIG_GLOBAL"]].filter((p): p is string => p !== undefined && p !== "");
    for (const file of settings) {
      // both directions (a writable folder holding the file, or lying inside a settings directory) and where a link really leads
      const root = writableOverlap(file, writable) ?? writableOverlap(await realpath(file).catch(() => file), writable);
      if (root !== undefined) return `${[...names][0] ?? command} reads its settings from ${file}, and an agent can write to ${root}, so code could be planted for it to run. Give agents read-only access to that folder, or do not enable ${[...names][0] ?? command}.`;
    }
    const targets = [cwd, ...args.flatMap((a) => argumentTargets(cwd, a))];
    for (const t of targets) {
      // the lexical path and where it really leads (a link inside a read-only folder can point into a writable one)
      const hit = writableOverlap(t, writable) ?? writableOverlap(await realpath(t).catch(() => t), writable);
      if (hit !== undefined) return `${[...names][0] ?? command} can run code defined in the directory it works with, and an agent can write to ${hit}, so code could be planted for it to run. Give agents read-only access to that folder, or use a program that only prints its operands (such as ls or cat).`;
    }
    return undefined;
  }

  private async loadResource(db: DbOrTx, id: string, ownerId: string): Promise<AuthorizeResource | null> {
    const r = (await db.select().from(resources).where(and(eq(resources.id, id), eq(resources.ownerId, ownerId), isNull(resources.deletedAt))).limit(1))[0];
    if (!r) return null;
    const base = { id: r.id, type: r.type as ResourceType, status: r.status as AuthorizeResource["status"], capabilities: r.capabilities };
    if (r.type !== "host_terminal") return base;
    // A host terminal whose stored scope no longer validates allows nothing (fail closed).
    const cfg = HostTerminalConfigSchema.safeParse(r.config);
    return { ...base, scope: cfg.success ? { commands: cfg.data.allowedCommands, cwds: cfg.data.allowedCwds } : { commands: [], cwds: [] } };
  }

  /** The active grant, or — only to explain a denial — the most recent revoked one. */
  private async loadGrant(db: DbOrTx, agentId: string, target: { resourceId: string | null } | { toolId: string }): Promise<AuthorizeGrant | null> {
    const targetCond = "toolId" in target ? eq(permissionGrants.toolId, target.toolId) : target.resourceId ? eq(permissionGrants.resourceId, target.resourceId) : undefined;
    if (!targetCond) return null;
    const g = (
      await db
        .select()
        .from(permissionGrants)
        .where(and(eq(permissionGrants.agentId, agentId), targetCond))
        .orderBy(sql`${permissionGrants.revokedAt} IS NULL DESC`, desc(permissionGrants.grantedAt))
        .limit(1)
    )[0];
    return g ? { id: g.id, capabilities: g.capabilities, restrictions: g.restrictions, revoked: g.revokedAt !== null } : null;
  }

  private async userControls(db: DbOrTx, resourceId: string): Promise<boolean> {
    const l = (await db.select({ id: resourceLeases.id }).from(resourceLeases).where(and(eq(resourceLeases.resourceId, resourceId), eq(resourceLeases.holderKind, "user_control"), isNull(resourceLeases.releasedAt))).limit(1))[0];
    return l !== undefined;
  }

  /** The owner's CURRENT approval policies (read through the gateway transaction like everything else here). */
  private async policies(db: DbOrTx, ownerId: string): Promise<readonly ApprovalPolicy[]> {
    const rows = await db.select().from(approvalPolicies).where(eq(approvalPolicies.ownerId, ownerId));
    return rows.map((p) => ({ id: p.id, resourceType: p.resourceType as ResourceType | null, resourceId: p.resourceId, toolId: p.toolId, capabilityKey: p.capabilityKey, requiresApproval: p.requiresApproval, expiryS: p.expiryS }));
  }
}

/**
 * Every path an argument could name. A plain argument is one path; `--option=value` names `value`; and a short option may have its value
 * attached (`-Cdir`, `-C/abs`), so every tail of a `-x…` argument is a candidate too. Taking more candidates only makes the check stricter.
 */
function argumentTargets(cwd: string, arg: string): string[] {
  if (!arg.startsWith("-")) return [resolve(cwd, arg)];
  const out = [resolve(cwd, arg)];
  const eq = arg.indexOf("=");
  if (eq >= 0) out.push(resolve(cwd, arg.slice(eq + 1)));
  if (!arg.startsWith("--")) for (let i = 2; i < arg.length; i++) out.push(resolve(cwd, arg.slice(i)));
  return out;
}
