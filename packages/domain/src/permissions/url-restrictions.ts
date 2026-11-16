/**
 * `GrantRestrictions` URL helpers (`urlAllow` / `urlDeny` / `allowInternal`, contracts/resource-adapters.md).
 *
 * Security model: this is a pure per-URL decision. It protects nothing unless the browser adapter applies it to EVERY
 * request the page makes, not only the URL the agent typed:
 *  - the adapter MUST install a context-level interception (a catch-all Playwright `context.route` matching every URL) that calls
 *    `checkUrlRestrictions` for each request and each redirect hop (main-frame navigations, subframes, subresources,
 *    `window.open`, link clicks, `location=` changes) and aborts the ones that fail; popups/new pages inherit the context;
 *  - non-http(s) schemes (`file:`, `data:`, `blob:`, `chrome:`) are blocked for navigations by the same hook;
 *  - the check on the agent-supplied URL is only the fast first gate.
 * Rules applied here:
 *  - only http(s), no embedded credentials;
 *  - internal targets (loopback, private/link-local/CGNAT/multicast ranges, internal IPv6, IPv4-mapped IPv6 literals and
 *    single-label or internal-suffix names) are denied by default, even with an empty allow list or a matching
 *    allow glob; a grant must opt in with `allowInternal: true`;
 *  - globs are normalized exactly like URL hosts (lower case, IDNA/punycode, trailing dot) and degenerate globs match
 *    nothing instead of widening to `*`.
 * Not decidable here: DNS rebinding (a public name resolving to an internal address). That is closed at the network layer
 * (environment bridge isolation + the opt-in `DOCKER-USER` rule, ADR-0006 / spike S4) and the UI warns until it is installed.
 */

export interface UrlRestrictions {
  readonly urlAllow?: readonly string[] | undefined;
  readonly urlDeny?: readonly string[] | undefined;
  /** Explicit opt-in to browse internal hosts (`localhost`, private ranges, …). Default: false. */
  readonly allowInternal?: boolean | undefined;
}

export type UrlCheck = { readonly allowed: true } | { readonly allowed: false; readonly reason: string };

type Glob = { readonly kind: "any" } | { readonly kind: "exact"; readonly host: string } | { readonly kind: "suffix"; readonly suffix: string };

/** Host as the URL parser would canonicalize it (lower case, punycode, IPv4 normalization, IPv6 in brackets); undefined if invalid. */
function canonicalHost(raw: string): string | undefined {
  if (raw.length === 0 || /[\s/?#@\\]/.test(raw)) return undefined;
  try {
    const url = new URL(`http://${raw}`);
    if (url.port !== "" || url.pathname !== "/" || url.search !== "" || url.hash !== "" || url.username || url.password) return undefined;
    const host = url.hostname.replace(/\.$/, "");
    return host.length > 0 && !host.startsWith(".") && !host.includes("..") ? host : undefined;
  } catch {
    return undefined;
  }
}

function parseGlob(glob: string): Glob | undefined {
  if (glob === "*") return { kind: "any" };
  const wildcard = glob.startsWith("*.");
  const rest = wildcard ? glob.slice(2) : glob;
  if (rest.includes("*")) return undefined; // `*.`, `*.*`, `a*b.com`, `*example.com` are not globs we accept
  const host = canonicalHost(rest);
  if (host === undefined) return undefined;
  return wildcard ? { kind: "suffix", suffix: host } : { kind: "exact", host };
}

/** True when `glob` is a usable host glob (call when a grant is saved so a malformed deny rule cannot be silently inert). */
export const validateHostGlob = (glob: string): boolean => parseGlob(glob) !== undefined;

/**
 * Host glob: exact host, `*` (any host), or `*.suffix` (any subdomain at any depth — never the bare domain and never a
 * look-alike such as `evilexample.com`). Both sides are canonicalized; an invalid glob matches nothing.
 */
export function hostMatchesGlob(host: string, glob: string): boolean {
  const g = parseGlob(glob);
  if (!g) return false;
  if (g.kind === "any") return true;
  const h = canonicalHost(host);
  if (h === undefined) return false;
  if (g.kind === "exact") return h === g.host;
  return h.endsWith(`.${g.suffix}`);
}

const INTERNAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".intranet", ".corp", ".private", ".home.arpa"] as const;

function ipv4Internal(a: number, b: number, c: number): boolean {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Parses the inside of `[...]` into eight 16-bit groups (supports `::` and a trailing dotted IPv4). */
function parseIpv6(inner: string): number[] | undefined {
  let text = inner;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number);
    if ([a, b, c, d].some((n) => n === undefined || n > 255)) return undefined;
    text = `${text.slice(0, dotted.index)}${(((a ?? 0) << 8) | (b ?? 0)).toString(16)}:${(((c ?? 0) << 8) | (d ?? 0)).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return undefined;
  const groups = (s: string): string[] => (s === "" ? [] : s.split(":"));
  const head = groups(halves[0] ?? "");
  const tail = halves.length === 2 ? groups(halves[1] ?? "") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return undefined;
  const all = [...head, ...(halves.length === 2 ? Array<string>(missing).fill("0") : []), ...tail];
  const nums = all.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : Number.NaN));
  return nums.length === 8 && nums.every((n) => !Number.isNaN(n)) ? nums : undefined;
}

function ipv6Internal(inner: string): boolean {
  const g = parseIpv6(inner);
  if (!g) return true; // unparseable literal: fail closed
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = g;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g7 === 1) return true; // ::1
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true; // fe80::/10 link-local, fec0::/10 site-local
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  const embedded = (hi: number, lo: number): boolean => ipv4Internal(hi >> 8, hi & 0xff, lo >> 8);
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) return embedded(g6, g7); // ::ffff:a.b.c.d and ::a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) return embedded(g6, g7); // NAT64
  if (g0 === 0x2002) return embedded(g1, g2); // 6to4
  return false;
}

/** True for a canonical URL hostname that addresses the local machine, a private network or an internal-only name. */
export function isInternalHost(host: string): boolean {
  if (host.startsWith("[") && host.endsWith("]")) return ipv6Internal(host.slice(1, -1));
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) return ipv4Internal(Number(v4[1]), Number(v4[2]), Number(v4[3]));
  if (!host.includes(".")) return true; // single-label names (localhost, intranet, a corporate short name)
  return INTERNAL_SUFFIXES.some((s) => host.endsWith(s));
}

/** Only http(s), no embedded credentials; internal targets denied unless opted in; deny wins over allow; empty allow list = any public host. */
export function checkUrlRestrictions(rawUrl: string, restrictions: UrlRestrictions): UrlCheck {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: "not a valid URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { allowed: false, reason: `scheme ${url.protocol.slice(0, -1)} is not allowed; only http and https` };
  if (url.username || url.password) return { allowed: false, reason: "URLs with embedded credentials are not allowed" };
  const host = url.hostname.replace(/\.$/, "");
  if (restrictions.allowInternal !== true && isInternalHost(host)) return { allowed: false, reason: `host ${host} is an internal address; this grant does not allow internal hosts` };
  if (restrictions.urlDeny?.some((g) => hostMatchesGlob(host, g))) return { allowed: false, reason: `host ${host} is denied by this grant` };
  const allow = restrictions.urlAllow ?? [];
  if (allow.length > 0 && !allow.some((g) => hostMatchesGlob(host, g))) return { allowed: false, reason: `host ${host} is not in this grant's allowed hosts` };
  return { allowed: true };
}
