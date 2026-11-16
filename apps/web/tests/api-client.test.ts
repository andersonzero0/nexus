import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError } from "../src/shared/api/client";

const json = (status: number, body: unknown, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": type } });

describe("ApiClient", () => {
  it("sends the CSRF header on mutations only", async () => {
    const f = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const api = new ApiClient({ fetch: f });
    await api.post("/x", {});
    await api.get("/y");
    const [, post] = f.mock.calls[0] as [URL, RequestInit];
    const [, get] = f.mock.calls[1] as [URL, RequestInit];
    expect((post.headers as Record<string, string>)["x-nexus-csrf"]).toBe("1");
    expect((get.headers as Record<string, string>)["x-nexus-csrf"]).toBeUndefined();
  });

  it("validates responses against the schema", async () => {
    const api = new ApiClient({ fetch: vi.fn().mockResolvedValue(json(200, { n: 1 })) });
    expect(await api.get("/a", { schema: z.object({ n: z.number() }) })).toEqual({ n: 1 });
    const bad = new ApiClient({ fetch: vi.fn().mockResolvedValue(json(200, { n: "x" })) });
    await expect(bad.get("/a", { schema: z.object({ n: z.number() }) })).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("maps problem+json to ApiError with code, issues and context", async () => {
    const problem = { type: "t", title: "x", status: 422, code: "PERMISSION_MISSING", detail: "no grant", context: { tool: "browser.click" }, issues: [{ path: ["a"], message: "m" }] };
    const api = new ApiClient({ fetch: vi.fn().mockResolvedValue(json(422, problem, "application/problem+json")) });
    const err = await api.post("/a", {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 422, code: "PERMISSION_MISSING", message: "no grant", context: { tool: "browser.click" } });
  });

  it("calls onUnauthenticated on 401", async () => {
    const onUnauthenticated = vi.fn();
    const problem = { type: "t", title: "x", status: 401, code: "UNAUTHENTICATED", detail: "d" };
    const api = new ApiClient({ fetch: vi.fn().mockResolvedValue(json(401, problem)), onUnauthenticated });
    await expect(api.get("/a")).rejects.toMatchObject({ isUnauthenticated: true });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it("reports a network failure plainly", async () => {
    const api = new ApiClient({ fetch: vi.fn().mockRejectedValue(new TypeError("failed")) });
    await expect(api.get("/a")).rejects.toMatchObject({ code: "NETWORK_ERROR" });
  });
});
