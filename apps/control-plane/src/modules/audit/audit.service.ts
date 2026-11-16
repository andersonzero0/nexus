import { Inject, Injectable } from "@nestjs/common";
import { uuidv7 } from "@nexus/domain";
import { DATABASE, type Database, type DbOrTx } from "../../infra/db/client.js";
import { auditRecords } from "../../infra/db/schema/index.js";
import { RedactionService } from "../../infra/redaction/redaction.module.js";

export interface AuditEntry {
  readonly actorKind: "user" | "agent" | "platform";
  readonly actorId?: string | null;
  /** e.g. `grant.created`, `operation.denied`, `credential.updated`. */
  readonly action: string;
  readonly targetKind: string;
  readonly targetId?: string | null;
  readonly executionId?: string | null;
  readonly outcome: "success" | "denied" | "failed";
  readonly details?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(RedactionService) private readonly redaction: RedactionService,
  ) {}

  /**
   * Appends an audit record. Pass the caller's transaction so the record commits or rolls back with the
   * state change it describes. `details` is redacted before it is written.
   */
  async record(entry: AuditEntry, tx?: DbOrTx): Promise<string> {
    const id = uuidv7();
    await (tx ?? this.db).insert(auditRecords).values({
      id,
      actorKind: entry.actorKind,
      actorId: entry.actorId ?? null,
      action: entry.action,
      targetKind: entry.targetKind,
      targetId: entry.targetId ?? null,
      executionId: entry.executionId ?? null,
      outcome: entry.outcome,
      details: this.redaction.redactJson(entry.details ?? {}),
    });
    return id;
  }
}
