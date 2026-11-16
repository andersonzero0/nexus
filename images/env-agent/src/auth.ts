import { createHash, timingSafeEqual } from "node:crypto";

const digest = (s: string): Buffer => createHash("sha256").update(s, "utf8").digest();

/**
 * Constant-time bearer check. Both sides are hashed first so the comparison always runs over 32 bytes regardless of
 * the length of what the caller sent (no length oracle, no early exit).
 */
export function isAuthorized(authorizationHeader: string | undefined, expectedToken: string): boolean {
  const m = /^Bearer (.+)$/.exec(authorizationHeader ?? "");
  const provided = m?.[1] ?? "";
  const ok = timingSafeEqual(digest(provided), digest(expectedToken));
  return ok && provided.length > 0;
}
