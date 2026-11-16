import { Inject, Injectable } from "@nestjs/common";
import { getCapability, type ToolSummary } from "@nexus/contracts";
import { asc } from "drizzle-orm";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { tools } from "../../infra/db/schema/index.js";

@Injectable()
export class ToolsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async list(): Promise<ToolSummary[]> {
    const rows = await this.db.select().from(tools).orderBy(asc(tools.key));
    return rows.map((t) => {
      const cap = t.capabilityKey ? getCapability(t.capabilityKey) : undefined;
      return {
        id: t.id,
        key: t.key,
        name: t.name,
        description: t.description,
        kind: t.kind as ToolSummary["kind"],
        resourceType: (t.resourceType as ToolSummary["resourceType"]) ?? null,
        capability: cap ? { key: cap.key, access: cap.access, sensitivity: cap.sensitivity } : null,
        enabled: t.enabled,
      };
    });
  }
}
