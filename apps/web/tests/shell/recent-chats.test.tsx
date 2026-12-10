// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Item = { id: string; title: string; status: string; pendingCount: number; agent: { id: string; name: string; deleted: boolean } };
const server = vi.hoisted(() => ({ items: [] as unknown[], asked: [] as string[] }));
vi.mock("../../src/app/providers", () => ({
  useApi: () => ({
    get: (path: string, opts?: { query?: { limit?: number } }) => {
      server.asked.push(`${path}?limit=${String(opts?.query?.limit)}`);
      return Promise.resolve({ items: server.items.slice(0, opts?.query?.limit ?? 50), nextCursor: null });
    },
  }),
}));
vi.mock("@nexus/contracts", async (orig) => ({ ...(await orig<object>()), ConversationListSchema: { parse: (v: unknown) => v } }));

import { RecentChats } from "../../src/app/recent-chats";

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const chat = (n: number, over: Partial<Item> = {}): Item => ({ id: uuid(n), title: `Chat ${String(n)}`, status: "idle", pendingCount: 0, agent: { id: uuid(900), name: "Nori", deleted: false }, ...over });

async function mount(path = "/", onNavigate?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRootRoute({ component: () => <RecentChats {...(onNavigate ? { onNavigate } : {})} /> });
  const any = createRoute({ getParentRoute: () => root, path: "$", component: () => null });
  const router = createRouter({ routeTree: root.addChildren([any]), history: createMemoryHistory({ initialEntries: [path] }), scrollRestoration: false });
  await router.load();
  render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
  return { client, router };
}

beforeEach(() => { server.items = []; server.asked = []; window.scrollTo = () => undefined; });
afterEach(cleanup);

describe("RecentChats", () => {
  it("shows the 8 newest chats as links to /c/<id> with the current one marked aria-current", async () => {
    server.items = Array.from({ length: 12 }, (_, i) => chat(i + 1));
    await mount(`/c/${uuid(3)}`);
    const list = await screen.findByRole("list", { name: "Recent chats" });
    const links = within(list).getAllByRole("link");
    expect(links).toHaveLength(8);
    expect(links[0]?.getAttribute("href")).toBe(`/c/${uuid(1)}`);
    expect(links.filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.getAttribute("href"))).toEqual([`/c/${uuid(3)}`]);
    expect(server.asked).toContain("/conversations?limit=8");
  });

  it("truncates a very long title but keeps the full title as the link's accessible name", async () => {
    const long = "Why does the quarterly export of every machine inventory keep failing on the third retry ".repeat(4).trim();
    server.items = [chat(1, { title: long })];
    await mount();
    const link = await screen.findByRole("link", { name: new RegExp(long.slice(0, 40)) });
    expect(link.getAttribute("aria-label") ?? link.textContent).toContain(long);
    expect(link.querySelector(".truncate")).not.toBeNull();
  });

  it("shows status text for replying and waiting-for-approval chats, never colour alone", async () => {
    server.items = [chat(1, { status: "replying" }), chat(2, { status: "waiting_for_approval", pendingCount: 1 }), chat(3)];
    await mount();
    const list = await screen.findByRole("list", { name: "Recent chats" });
    const rows = within(list).getAllByRole("link");
    expect(rows[0]?.textContent).toContain("Replying");
    expect(rows[1]?.textContent).toContain("Needs you");
    expect(rows[2]?.textContent).not.toMatch(/Replying|Needs you/);
  });

  it("renders nothing when there are no chats", async () => {
    const { client } = await mount();
    await waitFor(() => { expect(client.getQueryState(["conversations", "recent", 8])?.status).toBe("success"); });
    expect(screen.queryByRole("list", { name: "Recent chats" })).toBeNull();
    expect(screen.queryByText("Recent")).toBeNull();
  });

  it("a conversation created elsewhere appears after the conversations query is invalidated", async () => {
    const { client } = await mount();
    await waitFor(() => { expect(client.getQueryState(["conversations", "recent", 8])?.status).toBe("success"); });
    server.items = [chat(7, { title: "Made on the phone" })];
    await act(async () => { await client.invalidateQueries({ queryKey: ["conversations"] }); });
    expect(await screen.findByRole("link", { name: /Made on the phone/ })).toBeTruthy();
  });

  it("tells the drawer a chat was chosen", async () => {
    server.items = [chat(1)];
    const onNavigate = vi.fn();
    await mount("/", onNavigate);
    (await screen.findByRole("link", { name: /Chat 1/ })).click();
    await waitFor(() => { expect(onNavigate).toHaveBeenCalled(); });
  });
});
