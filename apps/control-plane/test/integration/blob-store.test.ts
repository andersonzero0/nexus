import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BLOB_STORE, BlobIntegrityError, type BlobStore } from "../../src/infra/blob/blob-store.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";

let h: Harness;
let store: BlobStore;

beforeAll(async () => {
  h = await startHarness();
  store = h.app.get<BlobStore>(BLOB_STORE);
}, 180_000);
afterAll(async () => {
  await h.stop();
});

const abs = (key: string) => join(h.dataDir, "blobs", key);

describe("FilesystemBlobStore", () => {
  it("round-trips bytes with sha256 and layout kind/yyyy/mm/id", async () => {
    const data = Buffer.from("fake-webp-bytes");
    const rec = await store.put({ kind: "visual_capture", contentType: "image/webp", data });
    expect(rec.storageKey).toMatch(/^visual_capture\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/);
    expect(rec.sizeBytes).toBe(data.length);
    const got = await store.get(rec.id);
    expect(got.data.equals(data)).toBe(true);
    expect(got.record.sha256).toBe(rec.sha256);
  });

  it("detects on-disk corruption (integrity check)", async () => {
    const rec = await store.put({ kind: "tool_output", contentType: "text/plain", data: Buffer.from("original") });
    writeFileSync(abs(rec.storageKey), "tampered!");
    await expect(store.get(rec.id)).rejects.toBeInstanceOf(BlobIntegrityError);
  });

  it("delete removes the file and the row", async () => {
    const rec = await store.put({ kind: "model_capture", contentType: "application/json", data: Buffer.from("{}") });
    await store.delete(rec.id);
    expect(existsSync(abs(rec.storageKey))).toBe(false);
    await expect(store.get(rec.id)).rejects.toThrow(/not found/);
    await store.delete(rec.id); // idempotent
  });

  it("deleteExpired removes only blobs past delete_after", async () => {
    const past = await store.put({ kind: "visual_capture", contentType: "image/webp", data: Buffer.from("old"), deleteAfter: new Date(Date.now() - 1000) });
    const future = await store.put({ kind: "visual_capture", contentType: "image/webp", data: Buffer.from("new"), deleteAfter: new Date(Date.now() + 3_600_000) });
    const keep = await store.put({ kind: "visual_capture", contentType: "image/webp", data: Buffer.from("forever") });
    expect(await store.deleteExpired()).toBe(1);
    await expect(store.get(past.id)).rejects.toThrow();
    await store.get(future.id);
    await store.get(keep.id);
  });

  it("sweeps orphan files and rows whose file is gone", async () => {
    const orphanDir = abs("tool_output/2000/01");
    mkdirSync(orphanDir, { recursive: true });
    writeFileSync(join(orphanDir, "orphan-file"), "x");
    const rec = await store.put({ kind: "tool_params", contentType: "application/json", data: Buffer.from("{}") });
    const { rmSync } = await import("node:fs");
    rmSync(abs(rec.storageKey));
    const res = await store.sweepOrphans();
    expect(res.files).toBeGreaterThanOrEqual(1);
    expect(res.rows).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(orphanDir, "orphan-file"))).toBe(false);
    await expect(store.get(rec.id)).rejects.toThrow(/not found/);
  });

  it("cannot be tricked into reading outside its root via a crafted row", async () => {
    const { Client } = await import("pg");
    const c = new Client({ connectionString: h.postgres.url });
    await c.connect();
    const id = "00000000-0000-7000-8000-000000000001";
    await c.query(
      `INSERT INTO nexus.blobs (id, kind, storage_key, content_type, size_bytes, sha256) VALUES ($1,'tool_output','../../etc/passwd','text/plain',1,'x')`,
      [id],
    );
    await c.end();
    await expect(store.get(id)).rejects.toThrow(/escapes the blob root/);
  });
});
