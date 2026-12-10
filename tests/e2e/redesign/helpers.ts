import AxeBuilder from "@axe-core/playwright";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { E2E_WEB_PORT } from "../env.ts";

export const PASSPHRASE = process.env["NEXUS_E2E_PASSPHRASE"] ?? "e2e-local-passphrase-123";
export const CSRF = { "x-nexus-csrf": "1", origin: `http://127.0.0.1:${E2E_WEB_PORT}` } as const;

/** Same passphrase flow as `tests/e2e/us4-approvals.spec.ts`. */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  const field = page.getByLabel("Passphrase");
  await field.waitFor();
  await field.fill(PASSPHRASE);
  await page.getByRole("button", { name: /continue|create|sign in|set up|start/i }).click();
  // below 768 px the navigation lives in a drawer, so the header-bar button is the visible sign of the shell
  await expect(page.getByRole("navigation", { name: "Main" }).or(page.getByRole("button", { name: "Open navigation" }))).toBeVisible();
}

export async function expectNoAxeViolations(page: Page): Promise<void> {
  const results = await new AxeBuilder({ page }).exclude("[data-live-announcer]").exclude("iframe").withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.help} -> ${v.nodes.map((n) => `${n.target.join(" ")} ${n.html.slice(0, 160)}`).join(" | ")}`)).toEqual([]);
}

/** Stores the theme preference the shell reads, then reloads so the boot script applies it. */
export async function setTheme(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.evaluate((t) => {
    localStorage.setItem("nexus.theme", t);
  }, theme);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(new RegExp(theme));
}

/** Clears the browser-local workspace arrangement and selection (contracts/workspace-storage.md). */
export async function clearWorkspace(page: Page): Promise<void> {
  await page.evaluate(() => {
    localStorage.removeItem("nexus.workspace.v1");
    sessionStorage.removeItem("nexus.workspace.selection");
  });
}

export type BlockKind = "agent" | "environment" | "resource";
export const block = (page: Page, kind: BlockKind, name: string): Locator => page.getByTestId(`block-${kind}`).filter({ hasText: name });

// ---- REST helpers (go through the web origin proxy, authenticated by the page's cookies) -------------------------

type Json = Record<string, unknown>;
const json = async <T>(res: { ok(): boolean; status(): number; text(): Promise<string>; json(): Promise<unknown> }, what: string): Promise<T> => {
  if (!res.ok()) throw new Error(`${what} failed: ${res.status().toString()} ${await res.text()}`);
  return (await res.json()) as T;
};

export async function listJson<T>(request: APIRequestContext, path: string): Promise<T[]> {
  return json<T[]>(await request.get(`/api${path}`), `GET ${path}`);
}

export async function seedProvider(request: APIRequestContext, label: string): Promise<{ id: string }> {
  const created = await json<{ id: string }>(await request.post("/api/providers", { data: { kind: "scripted", label }, headers: CSRF }), "create provider");
  await request.post(`/api/providers/${created.id}/verify`, { headers: CSRF });
  return created;
}

export async function seedAgent(request: APIRequestContext, name: string, providerId: string, toolKeys: string[] = []): Promise<{ id: string }> {
  const models = await listJson<{ modelId: string }>(request, `/providers/${providerId}/models`);
  const modelId = models[0]?.modelId ?? null;
  return json<{ id: string }>(await request.post("/api/agents", { data: { name, providerCredentialId: providerId, modelId, toolKeys }, headers: CSRF }), "create agent");
}

/** Creates an environment on the first ready template and waits until it is `running`. */
export async function seedEnvironment(request: APIRequestContext, name: string, opts: { cpuCores?: number; memoryMb?: number } = {}): Promise<{ id: string }> {
  const templates = await listJson<{ id: string; key: string }>(request, "/environment-templates");
  const template = templates.find((t) => t.key === "linux-desktop") ?? templates[0];
  if (!template) throw new Error("no environment template available");
  const env = await json<{ id: string }>(
    await request.post("/api/environments", { data: { name, templateId: template.id, cpuCores: opts.cpuCores ?? 1, memoryMb: opts.memoryMb ?? 2048, startNow: true }, headers: CSRF }),
    "create environment",
  );
  await expect
    .poll(async () => (await json<{ status: string }>(await request.get(`/api/environments/${env.id}`), "get environment")).status, { timeout: 150_000, intervals: [1000, 2000, 3000] })
    .toBe("running");
  return env;
}

export async function seedGrant(request: APIRequestContext, agentId: string, resourceId: string, capabilities: string[]): Promise<{ id: string }> {
  return json<{ id: string }>(await request.post("/api/grants", { data: { agentId, targetKind: "resource", resourceId, capabilities }, headers: CSRF }), "create grant");
}

/**
 * Brings the platform to an empty workspace regardless of what other specs did: revokes every active grant, deletes agents
 * (with history), environments (following the confirmation flow), manual resources and providers.
 */
export async function resetPlatform(request: APIRequestContext): Promise<void> {
  // a task that is still live (e.g. waiting for approval) keeps its agent from being deleted: end every one first
  const page = (await (await request.get("/api/executions?limit=100")).json().catch(() => ({ items: [] }))) as { items?: Array<{ id: string; state: string }> };
  for (const e of page.items ?? []) {
    if (["queued", "initializing", "running", "waiting_for_approval", "paused"].includes(e.state)) await request.post(`/api/executions/${e.id}/cancel`, { headers: CSRF });
  }
  for (const a of await listJson<{ id: string }>(request, "/approvals?status=pending")) await request.post(`/api/approvals/${a.id}/reject`, { data: {}, headers: CSRF });
  // custom approval policies from earlier specs would change what asks and what does not; only the built-in defaults stay
  for (const pol of await listJson<{ id: string; isDefault: boolean }>(request, "/approval-policies")) if (!pol.isDefault) await request.delete(`/api/approval-policies/${pol.id}`, { headers: CSRF });
  for (const g of await listJson<{ id: string }>(request, "/grants?active=true")) await request.delete(`/api/grants/${g.id}`, { headers: CSRF });
  for (const a of await listJson<{ id: string }>(request, "/agents")) await request.delete(`/api/agents/${a.id}?deleteHistory=true`, { headers: CSRF });
  for (const e of await listJson<{ id: string }>(request, "/environments")) {
    let res = await request.delete(`/api/environments/${e.id}`, { headers: CSRF });
    if (res.status() === 409) {
      const body = (await res.json()) as { context?: { confirmToken?: string } };
      const token = body.context?.confirmToken;
      if (token) res = await request.delete(`/api/environments/${e.id}?confirmToken=${encodeURIComponent(token)}`, { headers: CSRF });
    }
    if (!res.ok()) throw new Error(`delete environment ${e.id} failed: ${res.status().toString()}`);
  }
  await expect.poll(async () => (await listJson<Json>(request, "/environments")).length, { timeout: 60_000 }).toBe(0);
  for (const r of await listJson<{ id: string; originKind: string }>(request, "/resources")) {
    if (r.originKind === "manual") await request.delete(`/api/resources/${r.id}`, { headers: CSRF });
  }
  for (const p of await listJson<{ id: string }>(request, "/providers")) await request.delete(`/api/providers/${p.id}`, { headers: CSRF });
}
