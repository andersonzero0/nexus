import { Inject, Injectable } from "@nestjs/common";
import type { ProviderStatus } from "@nexus/contracts";
import { deriveAgentStatus, type AgentStatusResult } from "@nexus/domain";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { agents, modelCatalogEntries, providerCredentials } from "../../infra/db/schema/index.js";

export interface StatusSubject {
  readonly enabled: boolean;
  readonly providerCredentialId: string | null;
  readonly modelId: string | null;
}

/** Derives and persists `agents.status` whenever agent config, a credential, or the model catalog changes (FR-005). */
@Injectable()
export class AgentStatusService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async evaluate(s: StatusSubject, db: DbOrTx = this.db): Promise<AgentStatusResult> {
    const credential = s.providerCredentialId
      ? ((await db.select({ status: providerCredentials.status }).from(providerCredentials).where(eq(providerCredentials.id, s.providerCredentialId)).limit(1))[0] ?? null)
      : null;
    const model =
      credential && s.providerCredentialId && s.modelId
        ? ((
            await db
              .select({ available: modelCatalogEntries.available })
              .from(modelCatalogEntries)
              .where(and(eq(modelCatalogEntries.providerCredentialId, s.providerCredentialId), eq(modelCatalogEntries.modelId, s.modelId)))
              .limit(1)
          )[0] ?? null)
        : null;
    return deriveAgentStatus({
      enabled: s.enabled,
      providerCredentialId: s.providerCredentialId,
      modelId: s.modelId,
      credential: credential ? { status: credential.status as ProviderStatus } : null,
      model,
    });
  }

  /** Re-derives status for the given agents (non-deleted) and returns those whose status or reasons changed. */
  async reevaluate(agentIds: readonly string[], db: DbOrTx = this.db): Promise<Array<{ id: string; name: string }>> {
    if (agentIds.length === 0) return [];
    const rows = await db.select().from(agents).where(and(inArray(agents.id, [...agentIds]), isNull(agents.deletedAt)));
    const changed: Array<{ id: string; name: string }> = [];
    for (const a of rows) {
      const next = await this.evaluate(a, db);
      if (next.status !== a.status || JSON.stringify(next.reasons) !== JSON.stringify(a.statusReasons)) {
        await db.update(agents).set({ status: next.status, statusReasons: next.reasons, updatedAt: new Date() }).where(eq(agents.id, a.id));
        changed.push({ id: a.id, name: a.name });
      }
    }
    return changed;
  }

  async agentsUsingCredential(credentialId: string, db: DbOrTx = this.db): Promise<Array<{ id: string; name: string }>> {
    return db
      .select({ id: agents.id, name: agents.name })
      .from(agents)
      .where(and(eq(agents.providerCredentialId, credentialId), isNull(agents.deletedAt)));
  }
}
