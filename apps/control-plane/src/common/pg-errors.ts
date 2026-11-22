interface PgLike {
  code?: unknown;
  constraint?: unknown;
  cause?: unknown;
}

const unwrap = (e: unknown): PgLike | undefined => {
  let cur: unknown = e;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    const c = cur as PgLike;
    if (typeof c.code === "string") return c;
    cur = c.cause;
  }
  return undefined;
};

/** True for a Postgres unique violation (23505), optionally for a specific constraint/index name. */
export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const pg = unwrap(e);
  if (pg?.code !== "23505") return false;
  return constraint === undefined || pg.constraint === constraint;
}

/** True for a Postgres foreign-key violation (23503), optionally for a specific constraint name. */
export function isForeignKeyViolation(e: unknown, constraint?: string): boolean {
  const pg = unwrap(e);
  if (pg?.code !== "23503") return false;
  return constraint === undefined || pg.constraint === constraint;
}
