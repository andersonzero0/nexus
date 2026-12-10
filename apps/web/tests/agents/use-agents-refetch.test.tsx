// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ agents: [] as Array<{ id: string; name: string }> }));
vi.mock("../../src/app/providers", () => ({
  useApi: () => ({ get: () => Promise.resolve(server.agents.map((a) => ({ ...a }))) }),
}));

import { useAgents } from "../../src/features/agents/api";

function Names() {
  const { data } = useAgents();
  return <p data-testid="names">{(data ?? []).map((a) => a.name).join(",")}</p>;
}

afterEach(cleanup);

describe("useAgents", () => {
  it("shows an agent created elsewhere when a screen opens, even inside the stale window", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: 60_000 } } });
    const view = render(<QueryClientProvider client={client}><Names /></QueryClientProvider>);
    await waitFor(() => { expect(client.getQueryState(["agents"])?.status).toBe("success"); });
    view.unmount();
    server.agents = [{ id: "a1", name: "Made in another tab" }];
    render(<QueryClientProvider client={client}><Names /></QueryClientProvider>);
    await waitFor(() => { expect(screen.getByTestId("names").textContent).toBe("Made in another tab"); });
  });
});
