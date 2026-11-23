const MASK = "••••";

/** Returns a deep copy of `value` with the values at the given RFC 6901 pointers replaced by a mask. */
export function maskPointers<T>(value: T, pointers: readonly string[]): T {
  const copy = structuredClone(value) as unknown;
  for (const ptr of pointers) {
    if (ptr === "" || !ptr.startsWith("/")) continue;
    const parts = ptr.slice(1).split("/").map((p) => p.replaceAll("~1", "/").replaceAll("~0", "~"));
    let cur: unknown = copy;
    for (let i = 0; i < parts.length - 1 && cur !== null && typeof cur === "object"; i++) cur = (cur as Record<string, unknown>)[parts[i] as string];
    const last = parts[parts.length - 1];
    if (cur !== null && typeof cur === "object" && last !== undefined && last in (cur as Record<string, unknown>)) (cur as Record<string, unknown>)[last] = MASK;
  }
  return copy as T;
}
