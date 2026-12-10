// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as string[]);
vi.mock("../../src/app/providers", () => ({ useApi: () => ({ get: (path: string) => { calls.push(path); return Promise.resolve(path === "/history" ? { items: [], nextCursor: null } : { items: [], nextCursor: null }); } }) }));
vi.mock("@nexus/contracts", async (orig) => ({ ...(await orig<object>()), ConversationListSchema: { parse: (v: unknown) => v }, HistoryPageSchema: { parse: (v: unknown) => v } }));

import { useRecentConversations } from "../../src/features/conversations/api";
import { useHistory } from "../../src/features/history/api";

function Probe({ which }: { which: "recent" | "running" }) {
  const recent = useRecentConversations(8, which === "recent");
  const running = useHistory({ state: "running" }, which === "running");
  expect(recent.fetchStatus).toBeDefined();
  expect(running.fetchStatus).toBeDefined();
  return null;
}
afterEach(() => { cleanup(); vi.useRealTimers(); calls.length = 0; });

describe("what Home and the sidebar show about running work", () => {
  it.each([["recent", "/conversations"], ["running", "/history"]] as const)("%s is looked at again while the tab is open, not only after a mutation", async (which, path) => {
    vi.useFakeTimers();
    render(<QueryClientProvider client={new QueryClient()}><Probe which={which} /></QueryClientProvider>);
    await vi.advanceTimersByTimeAsync(100);
    const first = calls.filter((c) => c === path).length;
    expect(first).toBe(1);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(calls.filter((c) => c === path).length).toBeGreaterThan(first);
  });
});
