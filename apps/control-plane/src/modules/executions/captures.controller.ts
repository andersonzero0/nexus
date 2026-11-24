import { Controller, Get, Header, Inject, Param, Req, StreamableFile } from "@nestjs/common";
import type { VisualCapture } from "@nexus/contracts";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { notFound } from "../../common/errors.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { BLOB_STORE, type BlobStore } from "../../infra/blob/blob-store.js";
import { DATABASE, type Database } from "../../infra/db/client.js";
import { executionEvents, executions, visualCaptures } from "../../infra/db/schema/index.js";
import type { AuthedRequest } from "../auth/session.guard.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

@Controller()
export class CapturesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(BLOB_STORE) private readonly blobs: BlobStore,
  ) {}

  /** `GET /executions/:id/captures`: the visual timeline of one execution, oldest first. */
  @Get("executions/:id/captures")
  async list(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<VisualCapture[]> {
    const owned = (await this.db.select({ id: executions.id }).from(executions).where(and(eq(executions.id, id), eq(executions.ownerId, owner(req)))).limit(1))[0];
    if (!owned) throw notFound("Execution");
    const rows = await this.db
      .select({ c: visualCaptures, seq: executionEvents.seq })
      .from(visualCaptures)
      .leftJoin(executionEvents, eq(executionEvents.id, visualCaptures.eventId))
      .where(eq(visualCaptures.executionId, id))
      .orderBy(asc(visualCaptures.capturedAt), asc(visualCaptures.id));
    return rows.map(({ c, seq }) => ({
      id: c.id,
      executionId: c.executionId,
      resourceId: c.resourceId,
      source: c.source as VisualCapture["source"],
      toolInvocationId: c.toolInvocationId,
      eventSeq: seq,
      phase: c.phase as VisualCapture["phase"],
      capturedAt: c.capturedAt.toISOString(),
      width: c.width,
      height: c.height,
    }));
  }

  /** `GET /captures/:id/image`: the stored image (never cacheable by shared caches; it may show sensitive screens). */
  @Get("captures/:id/image")
  @Header("Cache-Control", "private, no-store")
  @Header("X-Content-Type-Options", "nosniff")
  async image(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<StreamableFile> {
    const row = (
      await this.db
        .select({ blobId: visualCaptures.blobId })
        .from(visualCaptures)
        .innerJoin(executions, eq(executions.id, visualCaptures.executionId))
        .where(and(eq(visualCaptures.id, id), eq(executions.ownerId, owner(req))))
        .limit(1)
    )[0];
    if (!row) throw notFound("Capture");
    const { record, data } = await this.blobs.get(row.blobId).catch(() => {
      throw notFound("Capture image");
    });
    return new StreamableFile(data, { type: record.contentType });
  }
}
