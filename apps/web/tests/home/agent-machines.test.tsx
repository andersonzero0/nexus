// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const calls = vi.hoisted(() => [] as string[]);
vi.mock("@nexus/contracts", async (orig) => ({ ...(await orig<object>()), AgentAccessSchema: { parse: (v: unknown) => v }, EnvironmentSummarySchema: { parse: (v: unknown) => v }, EnvironmentDetailSchema: { parse: (v: unknown) => v } }));
vi.mock("../../src/app/providers", () => ({
  useApi: () => ({
    post: (p: string) => { calls.push(`POST ${p}`); return Promise.resolve({}); },
    get: (path: string) => {
      calls.push(`GET ${path}`);
      if (path === `/agents/${U(1)}/access`) return Promise.resolve({ resources: [{ resource: { id: U(11), name: "Desk A", type: "desktop", status: "available" }, grant: { id: U(99), restrictions: null }, capabilities: [], toolsUsable: [] }] });
      if (path === "/environments") return Promise.resolve([{ id: U(21), name: "Machine A" }, { id: U(22), name: "Machine B" }]);
      if (path === `/environments/${U(21)}`) return Promise.resolve({ id: U(21), name: "Machine A", resources: [{ id: U(11), type: "desktop", name: "Desk A", status: "available" }, { id: U(12), type: "terminal", name: "Term A", status: "available" }] });
      if (path === `/environments/${U(22)}`) return Promise.resolve({ id: U(22), name: "Machine B", resources: [{ id: U(13), type: "desktop", name: "Desk B", status: "available" }] });
      return Promise.reject(new Error(`unexpected ${path}`));
    },
  }),
}));

import { useMachinesOf } from "../../src/features/chat/agent-machines";

function Probe() {
  const { machines, isPending } = useMachinesOf(U(1));
  return <p data-testid="out">{isPending ? "pending" : machines.map((m) => m.name).join(",") || "none"}</p>;
}
afterEach(cleanup);

describe("useMachinesOf", () => {
  it("lists only machines whose desktop the agent can already use, and never grants anything", async () => {
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Probe /></QueryClientProvider>);
    await waitFor(() => { expect(screen.getByTestId("out").textContent).toBe("Machine A"); });
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });
});
