import type { ModelCatalogEntry } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ModelCatalogService } from "../../src/modules/providers/model-catalog.service.js";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { loggedInClient, scriptedProvider } from "../helpers/scenario.js";

let h: Harness;
let c: TestApiClient;
let providerId: string;
let catalog: ModelCatalogService;
const discovered = (modelId: string) => ({ modelId, displayName: modelId });
const entry = async (modelId: string): Promise<ModelCatalogEntry | undefined> => (await catalog.list(providerId)).find((m) => m.modelId === modelId);

beforeAll(async () => {
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" });
  c = await loggedInClient(h);
  providerId = (await scriptedProvider(c)).id;
  catalog = h.app.get(ModelCatalogService);
}, 120_000);
afterAll(async () => {
  await (h as Harness | undefined)?.stop();
});

describe("model vision flag", () => {
  it("discovery guesses vision from the model name and marks it as detected", async () => {
    await catalog.applyDiscovery(providerId, "openai_compatible", [discovered("qwen2.5-vl-7b"), discovered("qwen2.5:3b")]);
    expect(await entry("qwen2.5-vl-7b")).toMatchObject({ supportsVision: true, visionSource: "detected" });
    expect(await entry("qwen2.5:3b")).toMatchObject({ supportsVision: false, visionSource: "detected" });
  });

  it("the owner can set vision; refreshing the catalog keeps the owner's choice", async () => {
    const r = await c.patch<ModelCatalogEntry>(`/providers/${providerId}/models/${encodeURIComponent("qwen2.5-vl-7b")}/vision`, { supportsVision: false });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ supportsVision: false, visionSource: "owner" });
    await catalog.applyDiscovery(providerId, "openai_compatible", [discovered("qwen2.5-vl-7b")]);
    expect(await entry("qwen2.5-vl-7b")).toMatchObject({ supportsVision: false, visionSource: "owner" });
  });

  it("a detected guess is refreshed, an unknown model answers 404", async () => {
    await catalog.applyDiscovery(providerId, "openai_compatible", [discovered("qwen2.5:3b")]);
    expect(await entry("qwen2.5:3b")).toMatchObject({ visionSource: "detected" });
    expect((await c.patch(`/providers/${providerId}/models/nope/vision`, { supportsVision: true })).status).toBe(404);
  });
});
