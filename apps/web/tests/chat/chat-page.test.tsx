// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const idle = { isPending: false, isError: false, error: null, mutate: vi.fn(), mutateAsync: vi.fn() };
const state = vi.hoisted(() => ({ detail: {}, error: undefined as Error | undefined, events: [] as unknown[], machines: [] as unknown[] }));

vi.mock("../../src/features/conversations/api", () => ({
  useConversation: () => (state.error ? { isPending: false, isError: true, error: state.error, data: undefined, refetch: vi.fn() } : { isPending: false, isError: false, data: state.detail }),
  useTurns: () => ({ isPending: false, isError: false, turns: [{ id: U(50), number: 1, kind: "reply", state: "waiting_for_approval", usedTools: true, excludedFromContext: false, events: state.events }], hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn() }),
  useConversationEvents: () => ({ isPending: false, isError: false, isSuccess: true, data: [] }),
  useSendMessage: () => idle, useStopConversation: () => idle, useResumeConversation: () => idle, usePatchConversation: () => idle,
}));
vi.mock("../../src/features/agents/api", () => ({ useAgent: () => ({ data: { modelId: "llama-3.3-70b", memoryMode: "none" } }) }));
vi.mock("../../src/features/conversations/use-conversation-live", () => ({ useConversationLive: () => undefined, useLiveTurnEvents: () => ({}) }));
vi.mock("../../src/features/conversations/manage-dialogs", () => ({ RenameDialog: () => null, DeleteConversationDialog: () => null }));
vi.mock("../../src/features/conversations/handoff-dialog", () => ({ HandoffDialog: () => null }));
vi.mock("../../src/features/conversations/context-meter", () => ({ ContextMeter: () => null }));
vi.mock("../../src/features/conversations/inline-approval", () => ({ InlineApproval: ({ approvalRequestId }: { approvalRequestId: string }) => <div data-testid="approval-card">{approvalRequestId}</div> }));
vi.mock("../../src/features/chat/agent-machines", () => ({ useMachinesOf: () => ({ machines: state.machines, isPending: false }) }));
vi.mock("../../src/features/monitor/live-view", () => ({ LiveView: () => <div data-testid="live-view" /> }));
vi.mock("../../src/features/monitor/take-control", () => ({ useTakeControlState: () => ({ held: false, canControl: true }) }));
vi.mock("../../src/features/environments/api", () => ({ useEnvironment: (id: string | null) => ({ data: id ? { id, status: "running", resolution: null, resources: [] } : undefined }), useEnvironmentAction: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock("../../src/shared/personality/agent-mascot", () => ({ AgentMascot: ({ state: s }: { state: string }) => <span data-testid="mascot" data-state={s} /> }));

import { ChatPage } from "../../src/features/chat/chat-page";

const detail = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: U(1), agent: { id: U(2), name: "Nori the researcher", deleted: false }, title: "Plan the move", titleSource: "auto", status: "idle", archived: false,
  createdAt: "2026-01-01T10:00:00.000Z", lastActivityAt: "2026-01-01T10:00:00.000Z", pendingCount: 0,
  meter: { usedTokens: 0, windowTokens: 1000, fraction: 0, level: "ok" }, seedNote: null, continuesFrom: null, continuedBy: null, activeTurn: null, pending: [],
  canSend: true, sendBlockedReason: null, lastSeq: 0, handoff: null, ...over,
});

async function mount() {
  const root = createRootRoute();
  const chat = createRoute({ getParentRoute: () => root, path: "/c/$conversationId", component: ChatPage });
  const home = createRoute({ getParentRoute: () => root, path: "/", component: () => <div>home</div> });
  const router = createRouter({ routeTree: root.addChildren([chat, home]), history: createMemoryHistory({ initialEntries: [`/c/${U(1)}`] }), scrollRestoration: false });
  await router.load();
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

beforeEach(() => { state.error = undefined; state.events = []; state.machines = []; state.detail = detail(); window.scrollTo = () => undefined; });
afterEach(cleanup);

describe("ChatPage", () => {
  it("shows mascot, agent name and model in mono, then the log and composer", async () => {
    await mount();
    const header = await screen.findByRole("group", { name: "Chat header" });
    expect(within(header).getByText("Plan the move")).toBeTruthy();
    expect(within(header).getByText("Nori the researcher")).toBeTruthy();
    expect(within(header).getByText("llama-3.3-70b").className).toContain("font-mono");
    expect(within(header).getByTestId("mascot").getAttribute("data-state")).toBe("idle");
    expect(await screen.findByRole("textbox")).toBeTruthy();
  });

  it("an unknown conversation id shows \"This chat no longer exists\" with a link home", async () => {
    state.error = new ApiError({ status: 404, code: "NOT_FOUND", message: "nope" });
    await mount();
    expect(await screen.findByText("This chat no longer exists")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Home/ }).getAttribute("href")).toBe("/");
  });

  it("a deleted agent opens read-only with the reason beside the composer", async () => {
    state.detail = detail({ agent: { id: U(2), name: "Old agent", deleted: true }, canSend: false, sendBlockedReason: { code: "NOT_FOUND", message: "This agent was deleted, so the chat is read-only." } });
    await mount();
    expect(await screen.findByText("This agent was deleted, so the chat is read-only.")).toBeTruthy();
    expect((await screen.findByTestId("mascot")).getAttribute("data-state")).toBe("asleep");
    expect(within(await screen.findByRole("group", { name: "Chat header" })).getByText("Agent deleted")).toBeTruthy();
  });

  it("a pending approval shows inline in the log", async () => {
    state.detail = detail({ status: "waiting_for_approval", pendingCount: 1 });
    state.events = [{ id: U(60), executionId: U(50), seq: 1, at: "2026-01-01T10:00:01.000Z", actor: "platform", type: "approval.requested", approvalRequestId: U(70), payload: { approvalRequestId: U(70), operation: "desktop.mouse", paramsMasked: {} } }];
    await mount();
    expect((await screen.findByTestId("approval-card")).textContent).toBe(U(70));
    expect((await screen.findByTestId("mascot")).getAttribute("data-state")).toBe("needs_you");
  });

  it("switching to another chat starts with an empty composer and a closed screen", async () => {
    state.machines = [{ id: U(21), name: "Machine A" }];
    state.detail = detail({ activeTurn: { id: U(50), number: 1, kind: "reply", state: "running" } });
    state.events = [{ id: U(60), executionId: U(50), seq: 1, at: "2026-01-01T10:00:01.000Z", actor: "agent", type: "tool.requested", payload: { toolKey: "desktop.mouse", paramsMasked: {} } }];
    const router = await mount();
    expect(await screen.findByTestId("live-view")).toBeTruthy();
    fireEvent.change(await screen.findByRole("textbox"), { target: { value: "a draft for the first chat" } });
    state.detail = detail({ id: U(2), activeTurn: null });
    await act(async () => { await router.navigate({ to: "/c/$conversationId", params: { conversationId: U(2) } }); });
    await waitFor(() => { expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(""); });
    expect(screen.queryByTestId("live-view")).toBeNull();
  });

  it("does not open the screen of a chat whose last turn already ended", async () => {
    state.machines = [{ id: U(21), name: "Machine A" }];
    state.detail = detail({ activeTurn: null });
    state.events = [{ id: U(60), executionId: U(50), seq: 1, at: "2026-01-01T10:00:01.000Z", actor: "agent", type: "tool.requested", payload: { toolKey: "desktop.mouse", paramsMasked: {} } }];
    await mount();
    expect(await screen.findByRole("button", { name: "Show screen" })).toBeTruthy();
    expect(screen.queryByTestId("live-view")).toBeNull();
  });

  it("has the chat title as the page heading", async () => {
    await mount();
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Plan the move");
  });

  it("a closed chat opens read-only with the reason beside the composer and the mascot asleep", async () => {
    state.detail = detail({ status: "closed", canSend: false, sendBlockedReason: { code: "NOT_FOUND", message: "This chat was closed." } });
    await mount();
    expect(await screen.findByText("This chat was closed.")).toBeTruthy();
    expect((await screen.findByTestId("mascot")).getAttribute("data-state")).toBe("asleep");
  });

  it("a chat whose agent has no model opens read-only with the reason beside the composer", async () => {
    state.detail = detail({ canSend: false, sendBlockedReason: { code: "AGENT_MISCONFIGURED", message: "This agent has no model connected." } });
    await mount();
    expect(await screen.findByText("This agent has no model connected.")).toBeTruthy();
  });

  it("has a Back to Home link for narrow screens", async () => {
    await mount();
    await waitFor(() => { expect(screen.getByRole("link", { name: "Back to Home" }).getAttribute("href")).toBe("/"); });
  });
});
