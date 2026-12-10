// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const agent = (n: number, over: Record<string, unknown> = {}) => ({ id: U(n), name: `Agent ${String(n)}`, description: null, enabled: true, status: "enabled", statusReasons: [], modelId: "m", memoryMode: "none", updatedAt: "2026-01-01T10:00:00.000Z", providerLabel: "P", ...over });
const d = vi.hoisted(() => ({
  agents: [] as unknown[], recent: [] as unknown[], approvals: [] as unknown[], running: [] as unknown[], providers: [] as unknown[], machines: [] as unknown[],
  create: vi.fn(), createdFor: [] as string[],
}));

vi.mock("../../src/features/agents/api", () => ({ useAgents: () => ({ isPending: false, isError: false, data: d.agents }) }));
vi.mock("../../src/features/providers/api", () => ({ useProviders: () => ({ isPending: false, isError: false, data: d.providers }) }));
vi.mock("../../src/features/approvals/api", () => ({ useApprovals: () => ({ isPending: false, isError: false, data: d.approvals }) }));
vi.mock("../../src/features/history/api", () => ({ useHistory: () => ({ isPending: false, isError: false, data: { pages: [{ items: d.running }] } }) }));
vi.mock("../../src/features/conversations/api", () => ({
  useRecentConversations: () => ({ isPending: false, isError: false, data: { items: d.recent } }),
  useCreateConversation: (agentId: string) => ({ isPending: false, isError: false, error: null, mutateAsync: (text: string) => { d.createdFor.push(agentId); return d.create(text) as Promise<unknown>; } }),
}));
vi.mock("../../src/features/chat/agent-machines", () => ({ useMachinesOf: () => ({ machines: d.machines, isPending: false }) }));
vi.mock("../../src/shared/personality/agent-mascot", () => ({ AgentMascot: ({ state }: { state: string }) => <span data-testid="mascot" data-state={state} /> }));

import { HomePage } from "../../src/features/home/home-page";

async function mount() {
  const root = createRootRoute();
  const home = createRoute({ getParentRoute: () => root, path: "/", component: HomePage });
  const chat = createRoute({ getParentRoute: () => root, path: "/c/$conversationId", component: () => <div data-testid="chat-route" />, validateSearch: (s: Record<string, unknown>) => ({ machine: typeof s["machine"] === "string" ? s["machine"] : undefined }) });
  const router = createRouter({ routeTree: root.addChildren([home, chat]), history: createMemoryHistory({ initialEntries: ["/"] }), scrollRestoration: false });
  await router.load();
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

beforeEach(() => {
  Object.assign(d, { agents: [agent(1), agent(2)], recent: [], approvals: [], running: [], providers: [{ id: U(80), status: "valid" }], machines: [], createdFor: [] });
  d.create.mockReset();
  d.create.mockResolvedValue({ conversation: { id: U(500) } });
  window.scrollTo = () => undefined;
});
afterEach(cleanup);

const box = async () => screen.findByRole("textbox", { name: "Message" });
const send = async (text: string) => { fireEvent.change(await box(), { target: { value: text } }); fireEvent.click(screen.getByRole("button", { name: "Send" })); };

describe("Home composer", () => {
  it("sends to the chosen agent and navigates to the new chat", async () => {
    const router = await mount();
    fireEvent.change(await screen.findByRole("combobox", { name: "Agent" }), { target: { value: U(2) } });
    await send("Hello there");
    await waitFor(() => { expect(router.state.location.pathname).toBe(`/c/${U(500)}`); });
    expect(d.create).toHaveBeenCalledWith("Hello there");
    expect(d.createdFor).toEqual([U(2)]);
  });

  it("starts with the agent of the most recent chat", async () => {
    d.recent = [{ id: U(300), title: "Old", status: "idle", agent: { id: U(2), name: "Agent 2", deleted: false } }];
    await mount();
    expect((await screen.findByRole<HTMLSelectElement>("combobox", { name: "Agent" })).value).toBe(U(2));
  });

  it("a disabled or deleted agent is not offered in the agent chip", async () => {
    d.agents = [agent(1, { enabled: false, status: "disabled" }), agent(2), agent(3, { status: "misconfigured" })];
    d.recent = [{ id: U(300), title: "Old", status: "idle", agent: { id: U(1), name: "Agent 1", deleted: false } }, { id: U(301), title: "Gone", status: "idle", agent: { id: U(9), name: "Deleted one", deleted: true } }];
    await mount();
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Agent" });
    expect([...select.options].map((o) => o.value)).toEqual([U(2)]);
    expect(select.value).toBe(U(2));
  });

  it("the machine chip lists only the machines the agent can use, and the chosen one rides along in the URL", async () => {
    d.machines = [{ id: U(21), name: "Machine A" }];
    const router = await mount();
    const chip = await screen.findByRole("combobox", { name: "Machine" });
    expect([...(chip as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["No machine", "Machine A"]);
    fireEvent.change(chip, { target: { value: U(21) } });
    await send("Look at the screen");
    await waitFor(() => { expect(router.state.location.pathname).toBe(`/c/${U(500)}`); });
    expect(router.state.location.search).toEqual({ machine: U(21) });
  });

  it("with no machine to choose it only points at the agent's page", async () => {
    await mount();
    await screen.findByRole("combobox", { name: "Agent" });
    expect(screen.queryByRole("combobox", { name: "Machine" })).toBeNull();
    expect(screen.getByRole("link", { name: /machine/i }).getAttribute("href")).toBe("/agents");
  });

  it("the composer takes focus on mount", async () => {
    await mount();
    await waitFor(async () => { expect(document.activeElement).toBe(await box()); });
  });
});

describe("Home states", () => {
  it("no agents shows the first-run state with a Create agent action", async () => {
    d.agents = [];
    await mount();
    expect(await screen.findByText("Create your first agent")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Create agent" }).getAttribute("href")).toBe("/agents");
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  });

  it("no model connected shows a Connect a model action and a disabled composer with the reason beside it", async () => {
    d.providers = [];
    await mount();
    expect(await screen.findByRole("link", { name: "Connect a model" })).toBeTruthy();
    expect((await box()).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/No model is connected yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
  });

  it("Needs you lists pending approvals with agent and machine and links to the Inbox; the empty state reads \"Nothing is waiting for you\"", async () => {
    await mount();
    expect(await screen.findByText("Nothing is waiting for you")).toBeTruthy();
    cleanup();
    d.approvals = [{ id: U(70), agent: { id: U(1), name: "Agent 1" }, resource: { id: U(11), name: "Desk A", type: "desktop" }, operation: "desktop.mouse", status: "pending" }];
    await mount();
    const list = await screen.findByRole("list", { name: "Needs you" });
    const row = within(list).getByRole("link");
    expect(row.textContent).toContain("Agent 1");
    expect(row.textContent).toContain("desktop.mouse");
    expect(row.textContent).toContain("Desk A");
    expect(row.getAttribute("href")).toBe("/approvals");
  });

  it("a Needs you row opens the chat it came from when it has one, the Inbox otherwise", async () => {
    d.approvals = [
      { id: U(70), agent: { id: U(1), name: "Agent 1" }, resource: null, operation: "desktop.mouse", status: "pending", conversation: { id: U(300), title: "Plan" } },
      { id: U(71), agent: { id: U(1), name: "Agent 1" }, resource: null, operation: "browser.click", status: "pending" },
    ];
    await mount();
    const rows = within(await screen.findByRole("list", { name: "Needs you" })).getAllByRole("link");
    expect(rows.map((r) => r.getAttribute("href"))).toEqual([`/c/${U(300)}`, "/approvals"]);
  });

  it("Running lists replying chats and running tasks with status text, and says nothing when idle", async () => {
    await mount();
    await screen.findByRole("textbox", { name: "Message" });
    expect(screen.queryByRole("list", { name: "Running" })).toBeNull();
    cleanup();
    d.recent = [{ id: U(300), title: "Plan the move", status: "replying", agent: { id: U(1), name: "Agent 1", deleted: false } }, { id: U(301), title: "Idle chat", status: "idle", agent: { id: U(1), name: "Agent 1", deleted: false } }];
    d.running = [{ kind: "execution", sortAt: "2026-01-01T10:00:00.000Z", execution: { id: U(400), agent: { id: U(2), name: "Agent 2" }, task: "Nightly export", state: "running" } }];
    await mount();
    const list = await screen.findByRole("list", { name: "Running" });
    const rows = within(list).getAllByRole("link");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Plan the move");
    expect(rows[0]?.textContent).toContain("Replying");
    expect(rows[0]?.getAttribute("href")).toBe(`/c/${U(300)}`);
    expect(rows[1]?.textContent).toContain("Nightly export");
    expect(rows[1]?.textContent).toContain("Running");
    expect(rows[1]?.getAttribute("href")).toBe(`/executions/${U(400)}`);
  });

  it("greets with what the agents are doing", async () => {
    d.recent = [{ id: U(300), title: "Plan", status: "replying", agent: { id: U(1), name: "Agent 1", deleted: false } }];
    d.approvals = [{ id: U(70), agent: { id: U(1), name: "Agent 1" }, resource: null, operation: "x", status: "pending" }];
    await mount();
    expect(await screen.findByText("1 agent is working, 1 needs you.")).toBeTruthy();
    expect(screen.getByTestId("mascot").getAttribute("data-state")).toBe("needs_you");
  });
});
