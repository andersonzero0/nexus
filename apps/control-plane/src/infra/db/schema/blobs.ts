import { sql } from "drizzle-orm";
import { bigint, check, index, text, uuid } from "drizzle-orm/pg-core";
import { nexus, tstz } from "./_shared.js";

export const BLOB_KINDS = ["visual_capture", "model_capture", "tool_output", "tool_params"] as const;
export type BlobKind = (typeof BLOB_KINDS)[number];

export const blobs = nexus.table(
  "blobs",
  {
    id: uuid("id").primaryKey(),
    kind: text("kind").notNull(),
    /** Relative path inside the BlobStore root. */
    storageKey: text("storage_key").notNull().unique(),
    contentType: text("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    createdAt: tstz("created_at").notNull().defaultNow(),
    deleteAfter: tstz("delete_after"),
  },
  (t) => [
    index("blobs_delete_after_idx").on(t.deleteAfter),
    check("blobs_kind_chk", sql`${t.kind} IN ('visual_capture','model_capture','tool_output','tool_params')`),
  ],
);
