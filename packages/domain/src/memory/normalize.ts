import { createHash } from "node:crypto";

/** lower(collapse_ws(trim(content))) — the key for duplicate detection (FR-035). */
export const normalizeMemoryText = (content: string): string => content.trim().replace(/\s+/g, " ").toLowerCase();

export const contentNormSha256 = (content: string): string => createHash("sha256").update(normalizeMemoryText(content)).digest("hex");
