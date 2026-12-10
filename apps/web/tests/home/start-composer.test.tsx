// @vitest-environment jsdom
import type { AgentSummary } from "@nexus/contracts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const agent = (n: number, over: Record<string, unknown> = {}): AgentSummary => ({ id: U(n), name: `Agent ${String(n)}`, description: "", enabled: true, status: "enabled", statusReasons: [], modelId: "m", memoryMode: "none", updatedAt: "2026-01-01T10:00:00.000Z", providerLabel: "P", ...over });
const d = vi.hoisted(() => ({ createdFor: [] as string[], machinesFor: [] as Array<string | null> }));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> }));
vi.mock("../../src/features/conversations/api", () => ({ useCreateConversation: (agentId: string) => ({ isPending: false, isError: false, error: null, mutateAsync: () => { d.createdFor.push(agentId); return Promise.resolve({ conversation: { id: U(500) } }); } }) }));
vi.mock("../../src/features/chat/agent-machines", () => ({ useMachinesOf: (agentId: string | null) => { d.machinesFor.push(agentId); return { machines: [], isPending: false }; } }));

import { StartComposer } from "../../src/features/home/start-composer";

beforeEach(() => { d.createdFor = []; d.machinesFor = []; window.scrollTo = () => undefined; });
afterEach(cleanup);

describe("StartComposer", () => {
  it("sends to the agent the chip shows when the chosen one stops being offered", async () => {
    const onStarted = vi.fn();
    const view = render(<StartComposer agents={[agent(1), agent(2)]} modelConnected onStarted={onStarted} />);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent" }).value).toBe(U(1));
    view.rerender(<StartComposer agents={[agent(1, { enabled: false, status: "disabled" }), agent(2)]} modelConnected onStarted={onStarted} />);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent" }).value).toBe(U(2));
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => { expect(onStarted).toHaveBeenCalled(); });
    expect(d.createdFor).toEqual([U(2)]);
    expect(d.machinesFor[d.machinesFor.length - 1]).toBe(U(2));
  });

  it("says why nothing can be sent when no agent is enabled", () => {
    render(<StartComposer agents={[agent(1, { enabled: false, status: "disabled" })]} modelConnected onStarted={vi.fn()} />);
    expect(screen.queryByRole("combobox", { name: "Agent" })).toBeNull();
    expect(screen.getByText(/No agent is enabled/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Enable an agent" }).getAttribute("href")).toBe("/agents");
    expect(screen.getByRole("button", { name: "Send" }).hasAttribute("disabled")).toBe(true);
  });

  it("starts fresh and takes focus when New chat is asked for", () => {
    render(<StartComposer agents={[agent(1)]} modelConnected onStarted={vi.fn()} />);
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "half a thought" } });
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => { window.dispatchEvent(new Event("nexus:new-chat")); });
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
  });

  it("takes the agent of the most recent chat even when that chat arrives after the agents", () => {
    const view = render(<StartComposer agents={[agent(1), agent(2)]} modelConnected onStarted={vi.fn()} />);
        view.rerender(<StartComposer agents={[agent(1), agent(2)]} preferredAgentId={U(2)} modelConnected onStarted={vi.fn()} />);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent" }).value).toBe(U(2));
  });

  it("keeps what the person picked when the preferred agent changes later", () => {
    const view = render(<StartComposer agents={[agent(1), agent(2), agent(3)]} preferredAgentId={U(1)} modelConnected onStarted={vi.fn()} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Agent" }), { target: { value: U(3) } });
    view.rerender(<StartComposer agents={[agent(1), agent(2), agent(3)]} preferredAgentId={U(2)} modelConnected onStarted={vi.fn()} />);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent" }).value).toBe(U(3));
  });
});
