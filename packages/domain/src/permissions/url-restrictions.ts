/** `GrantRestrictions` URL helpers (`urlAllow` / `urlDeny`, contracts/resource-adapters.md). */

export interface UrlRestrictions {
  readonly urlAllow?: readonly string[] | undefined;
  readonly urlDeny?: readonly string[] | undefined;
}

export type UrlCheck = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

/** Lower-cases and strips a trailing dot (`Example.com.` ≡ `example.com`). IPv6 keeps its brackets. */
const normalizeHost = (host: string): string => host.toLowerCase().replace(/\.$/, "");

/**
 * Host glob: exact host, `*` (any host), or `*.suffix` (any subdomain at any depth — never the bare domain
 * and never a look-alike such as `evilexample.com`).
 */
export function hostMatchesGlob(host: string, glob: string): boolean {
  const h = normalizeHost(host);
  const g = normalizeHost(glob);
  if (g === "*") return true;
  if (g.startsWith("*.")) return h.endsWith(g.slice(1)) && h.length > g.length - 1;
  return h === g;
}

/** Only http(s), no embedded credentials; deny wins over allow; an empty/absent allow list means any host. */
export function checkUrlRestrictions(rawUrl: string, restrictions: UrlRestrictions): UrlCheck {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { allowed: false, reason: `scheme ${url.protocol.slice(0, -1)} is not allowed; only http and https` };
  if (url.username || url.password) return { allowed: false, reason: "URLs with embedded credentials are not allowed" };
  const host = normalizeHost(url.hostname);
  if (restrictions.urlDeny?.some((g) => hostMatchesGlob(host, g))) return { allowed: false, reason: `host ${host} is denied by this grant` };
  const allow = restrictions.urlAllow ?? [];
  if (allow.length > 0 && !allow.some((g) => hostMatchesGlob(host, g))) return { allowed: false, reason: `host ${host} is not in this grant's allowed hosts` };
  return { allowed: true };
}
