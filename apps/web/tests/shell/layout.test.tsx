// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pending = vi.hoisted(() => ({ count: 0 }));
const live = vi.hoisted(() => ({ calls: 0 }));
const recent = vi.hoisted(() => ({ items: [] as unknown[] }));
vi.mock("@nexus/contracts", async (orig) => ({ ...(await orig<object>()), ConversationListSchema: { parse: (v: unknown) => v } }));
vi.mock("../../src/features/approvals/api", () => ({
  usePendingCount: () => pending.count,
  useApprovalsLive: () => { live.calls += 1; },
}));
vi.mock("../../src/features/agents/api", () => ({
  useAgents: () => ({ data: [{ id: "a1", name: "Research Agent", status: "ready" }] }),
}));
vi.mock("../../src/app/providers", () => ({
  AUTH_STATE_KEY: ["auth", "state"],
  useApi: () => ({ post: () => Promise.resolve({}), get: () => Promise.resolve({ items: recent.items, nextCursor: null }) }),
  useWs: () => ({ state: "open", onState: () => () => undefined }),
}));

import { AppLayout } from "../../src/app/layout";

beforeEach(() => {
  pending.count = 0;
  live.calls = 0;
  recent.items = [];
  window.scrollTo = () => undefined;
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});
afterEach(cleanup);

function setWide(wide: boolean): void {
  window.matchMedia = (query: string) => ({ matches: query.includes("min-width") ? wide : false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined, onchange: null, dispatchEvent: () => false }) as unknown as MediaQueryList;
}

async function mount(path: string) {
  const root = createRootRoute({ component: AppLayout });
  const page = createRoute({ getParentRoute: () => root, path: "$", component: () => <div>page</div> });
  const index = createRoute({ getParentRoute: () => root, path: "/", component: () => <div>home</div> });
  const router = createRouter({ routeTree: root.addChildren([index, page]), history: createMemoryHistory({ initialEntries: [path] }), scrollRestoration: false });
  await router.load();
  render(<QueryClientProvider client={new QueryClient()}><RouterProvider router={router} /></QueryClientProvider>);
  return router;
}

describe("AppLayout (wide)", () => {
  beforeEach(() => { setWide(true); });

  it("lays out as a row from the same decision that renders the sidebar, not a separate CSS breakpoint", async () => {
    await mount("/agents");
    await screen.findByRole("navigation", { name: "Main" });
    const root = screen.getByRole("main").parentElement;
    expect(root?.className).toContain("flex-row");
    expect(root?.className).not.toContain("md:flex-row");
  });

  it("has one Main navigation with the six places in order", async () => {
    await mount("/");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link").map((l) => l.textContent.replace(/\d+$/, ""))).toEqual(["Home", "Inbox", "Agents", "Machines", "Activity", "Settings"]);
  });

  it("marks the place that owns the current page", async () => {
    await mount("/resources");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Machines" }).getAttribute("aria-current")).toBe("page");
    expect(within(nav).getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBeNull();
  });

  it("shows the pending count on Inbox only when something waits", async () => {
    pending.count = 3;
    await mount("/");
    const badge = await screen.findByTestId("pending-badge");
    expect(badge.textContent).toBe("3");
    expect(badge.getAttribute("aria-label")).toBe("3 waiting for you");
    cleanup();
    pending.count = 0;
    await mount("/");
    await screen.findByRole("navigation", { name: "Main" });
    expect(screen.queryByTestId("pending-badge")).toBeNull();
  });

  it("puts New chat in the sidebar header and takes you Home", async () => {
    const router = await mount("/agents");
    await screen.findByRole("navigation", { name: "Main" });
    fireEvent.click(screen.getByRole("link", { name: "New chat" }));
    await waitFor(() => { expect(router.state.location.pathname).toBe("/"); });
  });

  it("lists recent chats between Inbox and the other places", async () => {
    recent.items = [{ id: "00000000-0000-4000-8000-000000000001", title: "Plan the move", status: "idle", pendingCount: 0, agent: { id: "a1", name: "Nori", deleted: false } }];
    await mount("/");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await within(nav).findByRole("link", { name: /Plan the move/ });
    const names = within(nav).getAllByRole("link").map((l) => l.textContent.replace(/\d+$/, ""));
    expect(names).toEqual(["Home", "Inbox", "Plan the move", "Agents", "Machines", "Activity", "Settings"]);
  });

  it("marks only the chat in Recent as current while a chat is open, not Home too", async () => {
    recent.items = [{ id: "00000000-0000-4000-8000-000000000001", title: "Plan the move", status: "idle", pendingCount: 0, agent: { id: "a1", name: "Nori", deleted: false } }];
    await mount("/c/00000000-0000-4000-8000-000000000001");
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await within(nav).findByRole("link", { name: /Plan the move/ });
    const current = within(nav).getAllByRole("link").filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent);
    expect(current).toEqual(["Plan the move"]);
  });

  it("New chat asks Home for a fresh composer, even when already there", async () => {
    await mount("/");
    await screen.findByRole("navigation", { name: "Main" });
    const asked = vi.fn();
    window.addEventListener("nexus:new-chat", asked);
    fireEvent.click(screen.getByRole("link", { name: "New chat" }));
    window.removeEventListener("nexus:new-chat", asked);
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("header icon controls are 44 px touch targets", async () => {
    await mount("/agents");
    await screen.findByRole("navigation", { name: "Main" });
    for (const name of ["Search", "New chat"]) expect(screen.getByRole(name === "New chat" ? "link" : "button", { name }).className).toContain("min-h-11");
  });

  it("subscribes to approvals once per layout mount", async () => {
    await mount("/");
    await screen.findByRole("navigation", { name: "Main" });
    expect(live.calls).toBeGreaterThanOrEqual(1);
    const afterMount = live.calls;
    await act(async () => { await Promise.resolve(); });
    expect(live.calls).toBe(afterMount);
  });

  it("opens search with Ctrl+K, finds a place by typing and goes there on Enter", async () => {
    const router = await mount("/agents");
    await screen.findByRole("navigation", { name: "Main" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("combobox", { name: "Search by name" });
    expect(screen.getByRole("dialog", { name: "Search NEXUS" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "mach" } });
    expect(await screen.findByRole("option", { name: "Machines" })).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => { expect(router.state.location.pathname).toBe("/environments"); });
  });

  it("leaves Ctrl+K to the canvas on /map (it has its own palette until phase 7)", async () => {
    await mount("/map");
    await screen.findByRole("navigation", { name: "Main" });
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("dialog", { name: "Search NEXUS" })).toBeNull();
  });

  it("finds an agent by name", async () => {
    await mount("/agents");
    await screen.findByRole("navigation", { name: "Main" });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.change(await screen.findByRole("combobox", { name: "Search by name" }), { target: { value: "research" } });
    expect(await screen.findByRole("option", { name: /Research Agent/ })).toBeTruthy();
  });
});

describe("AppLayout (narrow)", () => {
  beforeEach(() => { setWide(false); });

  it("shows how many approvals wait on the menu button, without opening the drawer", async () => {
    pending.count = 3;
    await mount("/agents");
    const menu = await screen.findByRole("button", { name: /Open navigation/ });
    expect(menu.getAttribute("aria-label")).toBe("Open navigation, 3 waiting for you");
    expect(within(menu).getByTestId("menu-pending-badge").textContent).toBe("3");
  });

  it("adds no badge to the menu button when nothing waits", async () => {
    await mount("/agents");
    const menu = await screen.findByRole("button", { name: "Open navigation" });
    expect(within(menu).queryByTestId("menu-pending-badge")).toBeNull();
  });

  it("lays out as a column, whatever the stylesheet breakpoint says", async () => {
    await mount("/agents");
    await screen.findByRole("button", { name: /Open navigation/ });
    const root = screen.getByRole("main").parentElement;
    expect(root?.className).toContain("flex-col");
    expect(root?.className).not.toContain("md:flex-row");
  });

  it("keeps the places in a drawer that Escape closes, returning focus to the menu button", async () => {
    await mount("/");
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();
    const menu = await screen.findByRole("button", { name: "Open navigation" });
    menu.focus();
    fireEvent.click(menu);
    const nav = await screen.findByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link")).toHaveLength(6);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Navigation" }), { key: "Escape" });
    await waitFor(() => { expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull(); });
    expect(document.activeElement).toBe(menu);
  });

  it("closes the drawer after choosing a place", async () => {
    const router = await mount("/");
    fireEvent.click(await screen.findByRole("button", { name: "Open navigation" }));
    fireEvent.click(await screen.findByRole("link", { name: "Agents" }));
    await waitFor(() => { expect(router.state.location.pathname).toBe("/agents"); });
    await waitFor(() => { expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull(); });
  });
});
