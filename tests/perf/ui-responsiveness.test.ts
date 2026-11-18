import { seedRunningDesktopEnvironment, type TestApiClient } from "../../packages/testkit/src/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CRYPTO, type CryptoService } from "../../apps/control-plane/src/infra/crypto/crypto.service.js";
import { startHarness, type Harness } from "../../apps/control-plane/test/helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../../apps/control-plane/test/helpers/scenario.js";

/**
 * T227 / SC-012: management screens respond within 1 s while 3 executions and 2 environments are running.
 * This is the server half of the budget (every request the screens make); the rendering half is covered by the Playwright
 * canvas performance spec and the E2E suites. Budget: p95 ≤ 1000 ms over 30 requests per endpoint, with a history of 300 runs.
 */
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.max(0, Math.ceil(xs.length * 0.95) - 1)] ?? Number.NaN;
const BUDGET_MS = 1000;
const SCREENS = ["/dashboard", "/agents", "/executions?limit=25", "/environments", "/resources", "/approvals", "/audit-records?limit=50", "/settings", "/providers", "/tools", "/grants?active=true"] as const;

let h: Harness;
let c: TestApiClient;

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  const agent = await createAgent(c, await scriptedProvider(c));
  const crypto = h.app.get<CryptoService>(CRYPTO);
  for (const name of ["perf-env-1", "perf-env-2"]) await seedRunningDesktopEnvironment(h.sql, { name, containerId: name.padEnd(64, "x"), networkId: name.padEnd(64, "y"), seal: (p) => crypto.encrypt(p) });
  // history: 300 finished runs, with events, so list and aggregate queries have something to scan
  await h.sql.query(
    `INSERT INTO nexus.executions (id, owner_id, agent_id, agent_snapshot, task, state, activity, limits, usage, created_at, started_at, ended_at)
     SELECT gen_random_uuid(), a.owner_id, a.id, jsonb_build_object('name', a.name, 'modelId', 'scripted-1', 'providerKind', 'scripted', 'providerCredentialId', null, 'instructionsSha256', 'x', 'toolKeys', '[]'::jsonb, 'limits', '{}'::jsonb),
            'history ' || g, CASE WHEN g % 5 = 0 THEN 'failed' ELSE 'completed' END, 'finished', '{"maxSteps":50,"maxDurationS":1800,"maxSpendUsd":null}'::jsonb,
            '{"inputTokens":10,"outputTokens":5,"estCostUsd":0.001}'::jsonb, now() - (g || ' minutes')::interval, now() - (g || ' minutes')::interval, now() - (g || ' minutes')::interval + interval '3 seconds'
     FROM nexus.agents a, generate_series(1, 300) g WHERE a.id = $1`,
    [agent.id],
  );
  // three executions that are running right now
  for (let i = 0; i < 3; i++) await claimAndStartStep(h, await submit(c, agent.id, `perf running ${String(i)}`), `runner-perf-${String(i)}`);
}, 180_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("SC-012: management screens with 3 running executions and 2 running environments", () => {
  it("has the intended load", async () => {
    const d = (await c.get<{ metrics: { activeExecutions: number; runningEnvironments: number } }>("/dashboard")).body;
    expect(d.metrics.activeExecutions).toBe(3);
    expect(d.metrics.runningEnvironments).toBe(2);
  });

  for (const path of SCREENS) {
    it(`answers ${path} within ${String(BUDGET_MS)} ms at p95`, async () => {
      await c.get(path); // warm the connection
      const times: number[] = [];
      for (let i = 0; i < 30; i++) {
        const started = performance.now();
        const r = await c.get(path);
        times.push(performance.now() - started);
        expect(r.status).toBe(200);
      }
      console.info(`SC-012 ${path} p95 ${p95(times).toFixed(1)} ms (max ${Math.max(...times).toFixed(1)} ms)`);
      expect(p95(times)).toBeLessThanOrEqual(BUDGET_MS);
    });
  }
});
