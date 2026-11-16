import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

/** Per-execution bearer token: random, bound to one execution and one runner claim, revoked at terminal state. */
export function mintExecutionToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export function tokenMatches(token: string, expectedHash: string | null): boolean {
  if (!expectedHash) return false;
  const a = Buffer.from(hashToken(token), "hex");
  const b = Buffer.from(expectedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}
