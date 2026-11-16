import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { and, eq, inArray, lte, sql } from "drizzle-orm";
import { uuidv7 } from "@nexus/domain";
import type { Database } from "../db/client.js";
import { blobs, type BlobKind } from "../db/schema/index.js";

export interface BlobRecord {
  readonly id: string;
  readonly kind: BlobKind;
  readonly storageKey: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface PutBlobInput {
  readonly kind: BlobKind;
  readonly contentType: string;
  readonly data: Buffer;
  /** Retention deadline; null = keep until explicitly deleted. */
  readonly deleteAfter?: Date | null;
}

export class BlobIntegrityError extends Error {
  constructor(id: string) {
    super(`Blob ${id} failed its sha256 integrity check`);
    this.name = "BlobIntegrityError";
  }
}

/** Port (research R13): the filesystem adapter below can be swapped for an S3-compatible one later. */
export interface BlobStore {
  put(input: PutBlobInput): Promise<BlobRecord>;
  get(id: string): Promise<{ record: BlobRecord; data: Buffer }>;
  delete(id: string): Promise<void>;
  /** Deletes blobs whose `delete_after` has passed; returns the number removed. */
  deleteExpired(now?: Date): Promise<number>;
  /** Removes files that have no row, and rows whose file is missing. */
  sweepOrphans(): Promise<{ files: number; rows: number }>;
}

export const BLOB_STORE = Symbol("NEXUS_BLOB_STORE");

/** `$NEXUS_DATA/blobs/<kind>/<yyyy>/<mm>/<id>` */
export class FilesystemBlobStore implements BlobStore {
  private readonly root: string;

  constructor(
    dataDir: string,
    private readonly db: Database,
  ) {
    this.root = resolve(dataDir, "blobs");
  }

  async put(input: PutBlobInput): Promise<BlobRecord> {
    const id = uuidv7();
    const now = new Date();
    const storageKey = [input.kind, String(now.getUTCFullYear()), String(now.getUTCMonth() + 1).padStart(2, "0"), id].join("/");
    const sha256 = createHash("sha256").update(input.data).digest("hex");
    const abs = this.absolute(storageKey);
    await mkdir(dirname(abs), { recursive: true, mode: 0o700 });
    // write-then-rename: a reader never sees a partial blob
    const tmp = `${abs}.${randomUUID()}.tmp`;
    await writeFile(tmp, input.data, { mode: 0o600 });
    await rename(tmp, abs);
    try {
      await this.db.insert(blobs).values({
        id,
        kind: input.kind,
        storageKey,
        contentType: input.contentType,
        sizeBytes: input.data.length,
        sha256,
        deleteAfter: input.deleteAfter ?? null,
      });
    } catch (err) {
      await rm(abs, { force: true });
      throw err;
    }
    return { id, kind: input.kind, storageKey, contentType: input.contentType, sizeBytes: input.data.length, sha256 };
  }

  async get(id: string): Promise<{ record: BlobRecord; data: Buffer }> {
    const row = (await this.db.select().from(blobs).where(eq(blobs.id, id)).limit(1))[0];
    if (!row) throw new Error(`Blob ${id} not found`);
    const data = await readFile(this.absolute(row.storageKey));
    if (createHash("sha256").update(data).digest("hex") !== row.sha256) throw new BlobIntegrityError(id);
    return {
      record: { id: row.id, kind: row.kind as BlobKind, storageKey: row.storageKey, contentType: row.contentType, sizeBytes: row.sizeBytes, sha256: row.sha256 },
      data,
    };
  }

  /** File first, then row (research R5): a crash in between leaves a row the sweeper reconciles. */
  async delete(id: string): Promise<void> {
    const row = (await this.db.select().from(blobs).where(eq(blobs.id, id)).limit(1))[0];
    if (!row) return;
    await rm(this.absolute(row.storageKey), { force: true });
    await this.db.delete(blobs).where(eq(blobs.id, id));
  }

  async deleteExpired(now: Date = new Date()): Promise<number> {
    const rows = await this.db.select({ id: blobs.id }).from(blobs).where(and(lte(blobs.deleteAfter, now)));
    for (const r of rows) await this.delete(r.id);
    return rows.length;
  }

  async sweepOrphans(): Promise<{ files: number; rows: number }> {
    const rows = await this.db.select({ id: blobs.id, key: blobs.storageKey }).from(blobs);
    const known = new Set(rows.map((r) => r.key));
    let files = 0;
    for await (const abs of walk(this.root)) {
      const key = relative(this.root, abs).split(sep).join("/");
      if (key.endsWith(".tmp")) {
        const age = Date.now() - (await stat(abs)).mtimeMs;
        if (age > 60_000) {
          await rm(abs, { force: true });
          files++;
        }
        continue;
      }
      if (!known.has(key)) {
        await rm(abs, { force: true });
        files++;
      }
    }
    const missing: string[] = [];
    for (const r of rows) {
      try {
        await stat(this.absolute(r.key));
      } catch {
        missing.push(r.id);
      }
    }
    if (missing.length > 0) await this.db.delete(blobs).where(inArray(blobs.id, missing));
    return { files, rows: missing.length };
  }

  /** Resolves a storage key and refuses anything escaping the blob root. */
  private absolute(storageKey: string): string {
    const abs = resolve(this.root, storageKey);
    if (abs !== this.root && !abs.startsWith(this.root + sep)) throw new Error("Blob path escapes the blob root");
    return abs;
  }
}

async function* walk(dir: string): AsyncGenerator<string> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else yield p;
  }
}

export const countBlobs = async (db: Database): Promise<number> =>
  (await db.select({ n: sql<number>`count(*)::int` }).from(blobs))[0]?.n ?? 0;
