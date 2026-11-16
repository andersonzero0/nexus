import { randomUUID } from "node:crypto";
import { idOf, type SqlExecutor } from "./sql.js";

export interface SeedResourceGrantOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly resourceId: string;
  readonly capabilities: readonly string[];
  /** `GrantRestrictions` (e.g. `{ urlAllow: [...], urlDeny: [...], allowInternal: false }`). */
  readonly restrictions?: Record<string, unknown>;
  readonly revoked?: boolean;
}

/**
 * Inserts an active resource grant directly in the DB (US2 is validated independently of the US3 grants API).
 * Bypasses `validateHostGlob` on purpose: tests that need invalid restrictions use this; real saves go through the API.
 */
export async function seedResourceGrant(db: SqlExecutor, o: SeedResourceGrantOptions): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO nexus.permission_grants (id, owner_id, agent_id, target_kind, resource_id, capabilities, restrictions, revoked_at, revoked_by)
     VALUES ($1,$2,$3,'resource',$4,$5::jsonb,$6::jsonb,$7,$8)`,
    [id, o.ownerId, o.agentId, o.resourceId, JSON.stringify(o.capabilities), JSON.stringify(o.restrictions ?? {}), o.revoked ? new Date() : null, o.revoked ? "user" : null],
  );
  return id;
}

/** Revokes a grant as the user would (immediate effect: the gateway reads grants on every call). */
export async function revokeGrant(db: SqlExecutor, grantId: string): Promise<void> {
  const r = await db.query("UPDATE nexus.permission_grants SET revoked_at = now(), revoked_by = 'user' WHERE id = $1 AND revoked_at IS NULL RETURNING id", [grantId]);
  idOf(r.rows[0], `active grant ${grantId}`);
}

export interface SeedDesktopGrantOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly desktopResourceId: string;
  readonly browserResourceId: string;
  readonly restrictions?: Record<string, unknown>;
}

/** Grants an agent everything the M1 desktop/browser catalog offers; `restrictions` apply to the browser grant. */
export async function seedDesktopAndBrowserGrants(db: SqlExecutor, o: SeedDesktopGrantOptions): Promise<{ desktopGrantId: string; browserGrantId: string }> {
  const desktopGrantId = await seedResourceGrant(db, { ownerId: o.ownerId, agentId: o.agentId, resourceId: o.desktopResourceId, capabilities: ["desktop.view", "desktop.input"] });
  const browserGrantId = await seedResourceGrant(db, {
    ownerId: o.ownerId,
    agentId: o.agentId,
    resourceId: o.browserResourceId,
    capabilities: ["browser.navigate", "browser.read", "browser.interact"],
    ...(o.restrictions ? { restrictions: o.restrictions } : {}),
  });
  return { desktopGrantId, browserGrantId };
}
