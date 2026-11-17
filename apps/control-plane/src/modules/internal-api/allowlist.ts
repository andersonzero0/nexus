import { INTERNAL_ROUTE_ALLOWLIST } from "@nexus/contracts";

/**
 * Route-allowlist guard (T175, FR-037, Principle III). Nothing under `/internal/v1` — the only surface the agent
 * runtime can reach — may read or change grants, approval policies, agent configuration, credentials, environments,
 * resources, settings or the audit log. Enforced twice: the server refuses to start with such a route, and
 * `tests/security/internal-api-allowlist.test.ts` runs the same check against the live route table.
 */
export const FORBIDDEN_INTERNAL_PATH = /grant|approval|polic|agent(?!-)|credential|provider|environment|resource|secret|setting|audit|permission|integration/i;

export function internalRouteViolations(routes: ReadonlyArray<{ readonly id: string; readonly path: string }>): string[] {
  const allowed = new Set<string>(INTERNAL_ROUTE_ALLOWLIST);
  const out: string[] = [];
  for (const r of routes) {
    if (!allowed.has(r.id)) out.push(`${r.id}: not in INTERNAL_ROUTE_ALLOWLIST`);
    if (FORBIDDEN_INTERNAL_PATH.test(r.path)) out.push(`${r.id}: path touches a forbidden area`);
  }
  return out;
}

export function assertInternalRoutesAllowed(routes: ReadonlyArray<{ readonly id: string; readonly path: string }>): void {
  const v = internalRouteViolations(routes);
  if (v.length > 0) throw new Error(`Internal API route table violates the allowlist: ${v.join("; ")}`);
}
