import { Controller, Get, Inject, Query } from "@nestjs/common";
import { AuditQuerySchema, type AuditQuery, type AuditRecord, type Page } from "@nexus/contracts";
import { and, desc, eq, gte, like, lt, lte, or, type SQL } from "drizzle-orm";
import { NexusError } from "../../common/errors.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { auditRecords } from "../../infra/db/schema/index.js";

type Row = typeof auditRecords.$inferSelect;
const encode = (r: Row): string => Buffer.from(JSON.stringify({ t: r.at.toISOString(), id: r.id })).toString("base64url");
function decode(c: string): { t: Date; id: string } {
  try {
    const o = JSON.parse(Buffer.from(c, "base64url").toString("utf8")) as { t?: string; id?: string };
    if (typeof o.t !== "string" || typeof o.id !== "string" || Number.isNaN(Date.parse(o.t))) throw new Error("bad");
    return { t: new Date(o.t), id: o.id };
  } catch {
    throw new NexusError("VALIDATION_FAILED", "Invalid cursor", { issues: [{ path: ["cursor"], message: "invalid" }] });
  }
}
const escapeLike = (s: string): string => s.replace(/[\\%_]/g, "\\$&");

/** `GET /audit-records` (FR-056): the append-only trail, newest first. */
@Controller("audit-records")
export class AuditController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  @Get()
  async list(@Query(new ZodValidationPipe(AuditQuerySchema)) q: AuditQuery): Promise<Page<AuditRecord>> {
    const conds: Array<SQL | undefined> = [];
    if (q.action) conds.push(q.action.endsWith("*") ? like(auditRecords.action, `${escapeLike(q.action.slice(0, -1))}%`) : eq(auditRecords.action, q.action));
    if (q.from) conds.push(gte(auditRecords.at, new Date(q.from)));
    if (q.to) conds.push(lte(auditRecords.at, new Date(q.to)));
    if (q.cursor) {
      const c = decode(q.cursor);
      conds.push(or(lt(auditRecords.at, c.t), and(eq(auditRecords.at, c.t), lt(auditRecords.id, c.id))));
    }
    const rows = await this.db.select().from(auditRecords).where(and(...conds)).orderBy(desc(auditRecords.at), desc(auditRecords.id)).limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
      items: page.map((r) => ({
        id: r.id,
        at: r.at.toISOString(),
        actorKind: r.actorKind as AuditRecord["actorKind"],
        actorId: r.actorId,
        action: r.action,
        targetKind: r.targetKind,
        targetId: r.targetId,
        executionId: r.executionId,
        outcome: r.outcome as AuditRecord["outcome"],
        details: r.details,
      })),
      nextCursor: rows.length > q.limit && last ? encode(last) : null,
    };
  }
}
