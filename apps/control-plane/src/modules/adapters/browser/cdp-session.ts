import { BrowserPolicyStateSchema, type BrowserPolicy } from "@nexus/contracts";
import { checkUrlRestrictions } from "@nexus/domain";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import type { GrantRestrictions } from "../adapter.js";
import { callEnvAgent } from "../env-agent.http.js";

const IDLE_CLOSE_MS = 60_000;
const CONNECT_TIMEOUT_MS = 20_000;

export interface BlockedRequest {
  readonly url: string;
  readonly reason: string;
}

const policyOf = (r: GrantRestrictions): BrowserPolicy => ({
  ...(r.urlAllow ? { urlAllow: [...r.urlAllow] } : {}),
  ...(r.urlDeny ? { urlDeny: [...r.urlDeny] } : {}),
  ...(r.allowInternal === undefined ? {} : { allowInternal: r.allowInternal }),
});

/**
 * One Playwright connection to an environment's Chromium through the authenticated env-agent proxy.
 *
 * Security, two layers. (1) The authoritative one is the env-agent's filtering proxy, which Chromium is forced through:
 * before each operation the CURRENT grant restrictions are pushed there (`PUT /browser/policy`) and it refuses every
 * request that fails `checkUrlRestrictions` (navigations, redirect hops, subresources, popups, workers). (2) A
 * catch-all `context.route` applies the same check to the requests Playwright does route (Playwright does NOT route
 * redirect hops, which is why layer 1 exists). The connection is closed after an idle period and the policy reset.
 */
export class CdpSession {
  private browser: Browser | undefined;
  private context: BrowserContext | undefined;
  private restrictions: GrantRestrictions = {};
  private idleTimer: NodeJS.Timeout | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  readonly blocked: BlockedRequest[] = [];

  constructor(
    private readonly envAgentUrl: string,
    private readonly token: string,
    private readonly onClosed: () => void,
  ) {}

  /**
   * Serializes operations on one browser (the resource is exclusive anyway; this protects against overlapping calls).
   * `restrictions === undefined` keeps whatever policy the last operation installed (used by captures, which must
   * neither loosen nor replace the agent's restrictions).
   */
  run<T>(restrictions: GrantRestrictions | undefined, fn: (page: Page) => Promise<T>): Promise<T> {
    const next = this.queue.then(async () => {
      if (restrictions !== undefined) {
        this.restrictions = restrictions;
        this.blocked.length = 0;
      }
      clearTimeout(this.idleTimer);
      try {
        if (restrictions !== undefined) await this.pushPolicy(policyOf(restrictions));
        const ctx = await this.ensureContext();
        return await fn(await this.currentPage(ctx));
      } finally {
        this.idleTimer = setTimeout(() => { void this.close(); }, IDLE_CLOSE_MS);
        this.idleTimer.unref();
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async pushPolicy(policy: BrowserPolicy): Promise<void> {
    const r = await callEnvAgent(this.envAgentUrl, this.token, "PUT", "/browser/policy", policy, 10_000);
    if (r.status !== 204) throw new Error(`env-agent refused the browser policy (${String(r.status)})`);
  }

  /** What the proxy refused during the current operation (empty when nothing was blocked or the agent is unreachable). */
  async blockedByProxy(): Promise<BlockedRequest[]> {
    try {
      const r = await callEnvAgent(this.envAgentUrl, this.token, "GET", "/browser/policy", undefined, 5000);
      const parsed = BrowserPolicyStateSchema.safeParse(JSON.parse(r.body.toString("utf8")));
      return parsed.success ? parsed.data.blocked.map((b) => ({ url: b.url, reason: b.reason })) : [];
    } catch {
      return [];
    }
  }

  private async ensureContext(): Promise<BrowserContext> {
    if (this.browser?.isConnected() && this.context) return this.context;
    await this.disconnect();
    // Make sure Chromium is up before attaching (the agent starts it if it is down).
    await callEnvAgent(this.envAgentUrl, this.token, "POST", "/browser/ensure", undefined, 15_000);
    const ws = `${this.envAgentUrl.replace(/^http/, "ws")}/browser/cdp`;
    const browser = await chromium.connectOverCDP(ws, { headers: { authorization: `Bearer ${this.token}` }, timeout: CONNECT_TIMEOUT_MS });
    browser.on("disconnected", () => {
      if (this.browser === browser) {
        this.browser = undefined;
        this.context = undefined;
        this.onClosed();
      }
    });
    const context = browser.contexts()[0] ?? (await browser.newContext());
    await context.route(/.*/, async (route) => {
      const url = route.request().url();
      const verdict = checkUrlRestrictions(url, this.restrictions);
      if (verdict.allowed) {
        await route.continue().catch(() => undefined);
      } else {
        this.blocked.push({ url, reason: verdict.reason });
        await route.abort("blockedbyclient").catch(() => undefined);
      }
    });
    this.browser = browser;
    this.context = context;
    return context;
  }

  private async currentPage(ctx: BrowserContext): Promise<Page> {
    const pages = ctx.pages().filter((p) => !p.isClosed());
    return pages.at(-1) ?? (await ctx.newPage());
  }

  private async disconnect(): Promise<void> {
    const b = this.browser;
    this.browser = undefined;
    this.context = undefined;
    await b?.close().catch(() => undefined);
  }

  async close(): Promise<void> {
    clearTimeout(this.idleTimer);
    await this.disconnect();
    // Back to the default policy (public hosts only) so the user's own browsing is not bound to the last grant.
    await this.pushPolicy({}).catch(() => undefined);
  }
}
