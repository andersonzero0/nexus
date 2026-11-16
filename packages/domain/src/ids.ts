import { randomBytes } from "node:crypto";

declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };

export type AgentId = Brand<string, "AgentId">;
export type ExecutionId = Brand<string, "ExecutionId">;
export type ResourceId = Brand<string, "ResourceId">;
export type EnvironmentId = Brand<string, "EnvironmentId">;
export type GrantId = Brand<string, "GrantId">;
export type ToolId = Brand<string, "ToolId">;
export type ProviderCredentialId = Brand<string, "ProviderCredentialId">;
export type ApprovalRequestId = Brand<string, "ApprovalRequestId">;

/** RFC 9562 UUIDv7: 48-bit unix-ms timestamp, version 7, variant 10, 74 random bits. */
export function uuidv7(now: number = Date.now(), rand: Uint8Array = randomBytes(10)): string {
  if (rand.length < 10) throw new RangeError("uuidv7 requires 10 random bytes");
  const b = new Uint8Array(16);
  // 48-bit big-endian timestamp (split to avoid 32-bit bit-ops overflow)
  const hi = Math.floor(now / 2 ** 32);
  const lo = now >>> 0;
  b[0] = (hi >>> 8) & 0xff;
  b[1] = hi & 0xff;
  b[2] = (lo >>> 24) & 0xff;
  b[3] = (lo >>> 16) & 0xff;
  b[4] = (lo >>> 8) & 0xff;
  b[5] = lo & 0xff;
  for (let i = 0; i < 10; i++) b[6 + i] = rand[i] ?? 0;
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

