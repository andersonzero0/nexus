import { randomBytes } from "node:crypto";

/** Canary secrets for SC-011: seeded into the system, then scanned for in DB dumps, blobs, logs and responses. */
export interface Canary {
  readonly name: string;
  readonly value: string;
}

export function makeCanary(name: string): Canary {
  return { name, value: `canary-${name}-${randomBytes(9).toString("hex")}` };
}

export const CANARIES = {
  providerKey: () => makeCanary("provider-key"),
  envToken: () => makeCanary("env-token"),
  passphrase: () => ({ name: "passphrase", value: `canary-pass-${randomBytes(9).toString("hex")}-Z9` }),
};

/** Returns the names of canaries found in `haystack` (empty = clean). */
export function findCanaries(haystack: string | Buffer, canaries: readonly Canary[]): string[] {
  const text = typeof haystack === "string" ? haystack : haystack.toString("latin1");
  return canaries.filter((c) => text.includes(c.value)).map((c) => c.name);
}
