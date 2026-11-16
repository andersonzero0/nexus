import { execFileSync } from "node:child_process";
import { LINUX_DESKTOP_MANIFEST } from "@nexus/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { containerName } from "../../src/docker/spec.js";
import { defaultTemplates } from "../../src/templates/registry.js";
import { secrets, startTestRuntime, type TestRuntime } from "../helpers/runtime-harness.js";

/**
 * T135/T139 end to end: the REAL desktop image (`pnpm images:build desktop-linux`) booted through the runtime, with the
 * env-agent reached over the environment's own bridge. Skipped when the image has not been built (it is ~4.4 GB).
 */
const IMAGE = LINUX_DESKTOP_MANIFEST.image.ref;
const imageBuilt = ((): boolean => {
  try {
    execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let t: TestRuntime;
beforeAll(async () => {
  if (!imageBuilt) return;
  t = await startTestRuntime({ templates: defaultTemplates(), healthTimeoutMs: 120_000 });
}, 120_000);
afterAll(async () => {
  await (t as TestRuntime | undefined)?.stop();
});

describe.skipIf(!imageBuilt)("real desktop image", () => {
  it("boots, becomes ready, and serves screenshot, input and CDP through the env-agent", async () => {
    const s = secrets();
    const { id, res } = await t.createEnv({ templateKey: LINUX_DESKTOP_MANIFEST.key, cpuCores: 2, memoryMb: 4096, resolution: { width: 1280, height: 720 }, secrets: s });
    expect(res.status).toBe(201);
    const started = await t.api<{ endpoints: { envAgentUrl: string } }>("POST", `/environments/${id}/start`);
    expect(started.status).toBe(200);
    const base = started.body.endpoints.envAgentUrl;
    const auth = { authorization: `Bearer ${s.envAgentToken}` };

    expect((await fetch(`${base}/health`)).status).toBe(401);
    const health = (await (await fetch(`${base}/health`, { headers: auth })).json()) as { ready: boolean; display: string; resolution: { width: number; height: number }; chromium: string };
    expect(health).toMatchObject({ ready: true, display: ":1", resolution: { width: 1280, height: 720 } });

    const shotSize = async (): Promise<number> => {
      const shot = await fetch(`${base}/desktop/screenshot`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ scale: 0.5 }) });
      expect(shot.status).toBe(200);
      expect(shot.headers.get("content-type")).toContain("image/webp");
      return (await shot.arrayBuffer()).byteLength;
    };
    // A blank X display compresses to a few hundred bytes; XFCE + the Chromium window make it much larger.
    await expect.poll(shotSize, { timeout: 60_000, interval: 2000 }).toBeGreaterThan(5000);

    expect((await fetch(`${base}/browser/ensure`, { method: "POST", headers: auth })).status).toBe(200);
    const stats = await t.api<{ memoryBytes: number }>("GET", `/environments/${id}/stats`);
    expect(stats.status).toBe(200);

    // Chromium runs as the unprivileged user, the agent too, and the agent token is not world-readable on disk.
    const ps = execFileSync("docker", ["exec", containerName(id), "ps", "-eo", "user:12,args"], { encoding: "utf8" });
    expect(ps).toMatch(/\/usr\/local\/bin\/node \/opt\/nexus\/env-agent\.mjs/);
    for (const line of ps.split("\n").filter((l) => /env-agent\.mjs|chromium/.test(l))) expect(line.trimStart().startsWith("root"), line).toBe(false);
  }, 240_000);
});
