/**
 * Minimal structural view of `pg.Pool` / `pg.Client` / a pg transaction client. Fixtures only need `query`, so the
 * testkit stays free of a `pg` dependency and of any import from `apps/*` (layer boundary).
 */
export interface SqlExecutor {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export function idOf(row: Record<string, unknown> | undefined, what: string): string {
  const id = row?.["id"];
  if (typeof id !== "string") throw new Error(`fixture: ${what} returned no id`);
  return id;
}
