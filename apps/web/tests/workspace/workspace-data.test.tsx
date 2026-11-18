// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiContext } from "../../src/app/providers";
import { ApiClient } from "../../src/shared/api/client";
import { CANVAS_POLL_MS, useWorkspaceData } from "../../src/features/workspace/data/use-workspace-data";
import { agent, ids, template } from "./fixtures";

const json = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function harness(agentCount: number) {
  const agents = Array.from({ length: agentCount }, (_, i) => agent(i + 1));
  const calls: string[] = [];
  const fetchImpl = vi.fn((input: RequestInfo | URL) => {
    const path = new URL(input as URL).pathname.replace(/^\/api/, "");
    calls.push(path);
    if (path === "/agents") return Promise.resolve(json(agents));
    if (path.startsWith("/agents/")) {
      const a = agents.find((x) => path.endsWith(x.id));
      return Promise.resolve(json({ ...a, instructions: "", providerCredentialId: null, modelSettings: { effort: "high", maxOutputTokens: 4096, thinkingDisplay: "omitted", refusalFallback: false }, limits: { maxSteps: 50, maxDurationS: 1800, maxSpendUsd: null }, toolKeys: [], version: 1, createdAt: a?.updatedAt }));
    }
    if (path === "/environments") return Promise.resolve(json([]));
    if (path === "/environment-templates") return Promise.resolve(json([template]));
    if (path === "/resources" || path === "/grants" || path === "/tools" || path === "/approval-policies") return Promise.resolve(json([]));
    return Promise.resolve(new Response("{}", { status: 404 }));
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const api = new ApiClient({ baseUrl: "/api", fetch: fetchImpl as unknown as typeof fetch });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}><ApiContext.Provider value={api}>{children}</ApiContext.Provider></QueryClientProvider>;
  return { calls, wrapper, agents };
}

afterEach(() => { vi.useRealTimers(); });

describe("useWorkspaceData (T049)", () => {
  it("derives agent blocks with the effort from each agent's detail", async () => {
    const h = harness(3);
    const { result } = renderHook(() => useWorkspaceData(), { wrapper: h.wrapper });
    await waitFor(() => { expect(result.current.blocks.filter((b) => b.kind === "agent" && b.effort === "high")).toHaveLength(3); });
    expect(result.current.allFetched).toBe(true);
  });

  it("100 agents with unchanged updatedAt cause zero detail requests per poll tick", async () => {
    const h = harness(100);
    const { result } = renderHook(() => useWorkspaceData(), { wrapper: h.wrapper });
    await waitFor(() => { expect(result.current.blocks).toHaveLength(100); expect(h.calls.filter((c) => c.startsWith("/agents/")).length).toBe(100); }, { timeout: 10_000 });
    const detailsAfterLoad = h.calls.filter((c) => c.startsWith("/agents/")).length;
    const listAfterLoad = h.calls.filter((c) => c === "/agents").length;
    await waitFor(() => { expect(h.calls.filter((c) => c === "/agents").length).toBeGreaterThan(listAfterLoad); }, { timeout: CANVAS_POLL_MS * 3 });
    expect(h.calls.filter((c) => c.startsWith("/agents/")).length).toBe(detailsAfterLoad);
    expect(ids.agent(1)).toBeTruthy();
  }, 20_000);
});
