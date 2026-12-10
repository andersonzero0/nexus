// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const s = vi.hoisted(() => ({ held: false, status: "running", start: vi.fn() }));
vi.mock("../../src/features/monitor/live-view", () => ({ LiveView: ({ environmentId, compact }: { environmentId: string; compact?: boolean }) => <div data-testid="live-view" data-env={environmentId} data-compact={String(compact === true)} /> }));
vi.mock("../../src/features/monitor/take-control", () => ({ useTakeControlState: () => ({ held: s.held, canControl: true }) }));
vi.mock("../../src/features/environments/api", () => ({
  useEnvironment: (id: string | null) => ({ data: id ? { id, status: s.status, resolution: null, resources: [{ id: U(900), type: "desktop", name: "Desk", status: "available" }] } : undefined }),
  useEnvironmentAction: () => ({ mutate: s.start, isPending: false }),
}));

import { ScreenPanel, shouldOpenScreen } from "../../src/features/chat/screen-panel";

const machines = [{ id: U(1), name: "Machine A" }, { id: U(2), name: "Machine B" }] as never;
const tool = (executionId: string, toolKey: string) => ({ id: U(5), executionId, seq: 1, at: "2026-01-01T10:00:00.000Z", actor: "agent", type: "tool.requested", payload: { toolKey, paramsMasked: {} } }) as never;

beforeEach(() => { s.held = false; s.status = "running"; s.start.mockReset(); });
afterEach(cleanup);

describe("shouldOpenScreen", () => {
  it.each([
    ["no desktop tool", [tool(U(10), "calculator.evaluate")], false],
    ["a desktop tool in this turn", [tool(U(10), "calculator.evaluate"), tool(U(10), "desktop.mouse")], true],
    ["a desktop tool in an earlier turn only", [tool(U(11), "desktop.screenshot")], false],
    ["no events", [], false],
  ])("%s", (_name, events, expected) => {
    expect(shouldOpenScreen(events, U(10))).toBe(expected);
  });
});

describe("ScreenPanel", () => {
  const chat = <p>the chat</p>;

  it("opens when the agent first uses the desktop in the turn and stays open when the turn ends", () => {
    const view = render(<ScreenPanel machines={machines} openRequested={false} wide>{chat}</ScreenPanel>);
    expect(screen.queryByTestId("live-view")).toBeNull();
    view.rerender(<ScreenPanel machines={machines} openRequested wide>{chat}</ScreenPanel>);
    expect(screen.getByTestId("live-view")).toBeTruthy();
    view.rerender(<ScreenPanel machines={machines} openRequested={false} wide>{chat}</ScreenPanel>);
    expect(screen.getByTestId("live-view")).toBeTruthy();
  });

  it("opens on the machine chosen on Home", () => {
    render(<ScreenPanel machines={machines} openRequested={false} initialMachineId={U(2)} wide>{chat}</ScreenPanel>);
    expect(screen.getByTestId("live-view").getAttribute("data-env")).toBe(U(2));
  });

  it("lets the person pick between machines only when there are several", () => {
    render(<ScreenPanel machines={machines} openRequested wide>{chat}</ScreenPanel>);
    fireEvent.change(screen.getByRole("combobox", { name: "Machine screen" }), { target: { value: U(2) } });
    expect(screen.getByTestId("live-view").getAttribute("data-env")).toBe(U(2));
    cleanup();
    render(<ScreenPanel machines={[machines[0]] as never} openRequested wide>{chat}</ScreenPanel>);
    expect(screen.queryByRole("combobox", { name: "Machine screen" })).toBeNull();
  });

  it("Close hides the screen; Expand gives the view its controls", () => {
    render(<ScreenPanel machines={machines} openRequested wide>{chat}</ScreenPanel>);
    expect(screen.getByTestId("live-view").getAttribute("data-compact")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    expect(screen.getByTestId("live-view").getAttribute("data-compact")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Close screen" }));
    expect(screen.queryByTestId("live-view")).toBeNull();
  });

  it("Close is disabled with a reason while take-control is held", () => {
    s.held = true;
    render(<ScreenPanel machines={machines} openRequested wide>{chat}</ScreenPanel>);
    const close = screen.getByRole("button", { name: "Close screen" });
    expect(close.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Hand control back to the agent before closing/)).toBeTruthy();
  });

  it("a stopped machine shows \"Machine stopped\" with a Start action instead of a live view", () => {
    s.status = "stopped";
    render(<ScreenPanel machines={machines} openRequested wide>{chat}</ScreenPanel>);
    expect(screen.getByText("Machine stopped")).toBeTruthy();
    expect(screen.queryByTestId("live-view")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(s.start).toHaveBeenCalledWith(U(1));
  });

  it("without a machine the agent can use it shows only the chat", () => {
    render(<ScreenPanel machines={[]} openRequested wide>{chat}</ScreenPanel>);
    expect(screen.getByText("the chat")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /screen/i })).toBeNull();
  });

  it("keeps the chat mounted (draft included) when the machines arrive and when the width changes", () => {
    function Draft() { const [t, setT] = useState(""); return <input aria-label="draft" value={t} onChange={(e) => { setT(e.target.value); }} />; }
    const view = render(<ScreenPanel machines={[]} openRequested={false} wide><Draft /></ScreenPanel>);
    fireEvent.change(screen.getByLabelText("draft"), { target: { value: "typing" } });
    view.rerender(<ScreenPanel machines={machines} openRequested={false} wide><Draft /></ScreenPanel>);
    expect(screen.getByLabelText<HTMLInputElement>("draft").value).toBe("typing");
    view.rerender(<ScreenPanel machines={machines} openRequested={false} wide={false}><Draft /></ScreenPanel>);
    expect(screen.getByLabelText<HTMLInputElement>("draft").value).toBe("typing");
    view.rerender(<ScreenPanel machines={[]} openRequested={false} wide={false}><Draft /></ScreenPanel>);
    expect(screen.getByLabelText<HTMLInputElement>("draft").value).toBe("typing");
  });

  it("while control is held the machine picker is locked", () => {
    s.held = true;
    render(<ScreenPanel machines={machines} openRequested wide>{chat}</ScreenPanel>);
    expect(screen.getByRole("combobox", { name: "Machine screen" }).hasAttribute("disabled")).toBe(true);
  });

  it("while control is held the Chat tab cannot hide the screen", () => {
    s.held = true;
    render(<ScreenPanel machines={machines} openRequested={false} initialMachineId={U(1)} wide={false}>{chat}</ScreenPanel>);
    const tabs = screen.getByRole("tablist", { name: "Chat and screen" });
    expect(within(tabs).getByRole("tab", { name: "Chat" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("live-view")).toBeTruthy();
  });

  it("on a narrow screen says when the agent is using the screen while the Chat tab is showing", () => {
    const view = render(<ScreenPanel machines={machines} openRequested={false} wide={false}>{chat}</ScreenPanel>);
    expect(screen.queryByText("in use")).toBeNull();
    view.rerender(<ScreenPanel machines={machines} openRequested wide={false}>{chat}</ScreenPanel>);
    expect(within(screen.getByRole("tablist", { name: "Chat and screen" })).getByText("in use")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("tablist", { name: "Chat and screen" })).getByRole("tab", { name: /Screen/ }));
    expect(screen.queryByText("in use")).toBeNull();
  });

  it("a machine asked for that the agent cannot use opens nothing", () => {
    render(<ScreenPanel machines={machines} openRequested={false} initialMachineId={U(77)} wide>{chat}</ScreenPanel>);
    expect(screen.queryByTestId("live-view")).toBeNull();
    expect(screen.getByRole("button", { name: "Show screen" })).toBeTruthy();
  });

  it("opens on the asked-for machine once the machines have arrived", () => {
    const view = render(<ScreenPanel machines={[]} openRequested={false} initialMachineId={U(2)} wide>{chat}</ScreenPanel>);
    view.rerender(<ScreenPanel machines={machines} openRequested={false} initialMachineId={U(2)} wide>{chat}</ScreenPanel>);
    expect(screen.getByTestId("live-view").getAttribute("data-env")).toBe(U(2));
  });

  it("narrow width renders a Screen tab above the chat", () => {
    render(<ScreenPanel machines={machines} openRequested={false} wide={false}>{chat}</ScreenPanel>);
    const tabs = screen.getByRole("tablist", { name: "Chat and screen" });
    expect(within(tabs).getAllByRole("tab").map((t) => t.textContent)).toEqual(["Chat", "Screen"]);
    expect(screen.getByText("the chat")).toBeTruthy();
    fireEvent.click(within(tabs).getByRole("tab", { name: "Screen" }));
    expect(screen.getByTestId("live-view")).toBeTruthy();
  });
});
