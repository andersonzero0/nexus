// @vitest-environment jsdom
import type { PromptTestCreated, PromptTestView } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const create = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown, data: undefined as PromptTestCreated | undefined };
const tests = new Map<string, PromptTestView | null>();
vi.mock("../../src/features/prompt/api", () => ({
  useCreatePromptTests: () => create,
  usePromptTest: (id: string) => ({ isPending: false, isError: false, data: tests.get(id) }),
}));

import { PromptTestPanel, TestResultView } from "../../src/features/prompt/test-panel";

afterEach(() => { cleanup(); create.mutate.mockReset(); create.data = undefined; tests.clear(); });

const view = (over: Partial<PromptTestView> = {}): PromptTestView => ({
  id: "0190a0a0-0000-7000-8000-000000000001", label: "A", groupId: "0190a0a0-0000-7000-8000-0000000000ff", state: "done", config: { baseMode: "default" }, promptTokens: 500, ...over,
});

describe("test panel", () => {
  it("a single test sends one configuration; the button needs a message", () => {
    render(<PromptTestPanel agentId="a" hasCustom={false} />);
    const run = screen.getByRole<HTMLButtonElement>("button", { name: "Run test" });
    expect(run.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Sample message"), { target: { value: "delete the old logs" } });
    fireEvent.click(run);
    expect(create.mutate).toHaveBeenCalledWith({ sampleMessage: "delete the old logs", configs: [{ label: "A", baseMode: "default" }] });
  });

  it("side by side sends two labelled configurations; Custom is offered only with a stored copy", () => {
    const { rerender } = render(<PromptTestPanel agentId="a" hasCustom={false} />);
    expect(screen.queryByRole("option", { name: "Custom" })).toBeNull();
    rerender(<PromptTestPanel agentId="a" hasCustom />);
    expect(screen.getAllByRole("option", { name: "Custom" }).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Sample message"), { target: { value: "hi" } });
    fireEvent.click(screen.getByLabelText("Compare side by side"));
    fireEvent.change(screen.getByLabelText("Configuration B"), { target: { value: "custom" } });
    fireEvent.click(screen.getByRole("button", { name: "Run test" }));
    expect(create.mutate).toHaveBeenCalledWith({ sampleMessage: "hi", configs: [{ label: "A", baseMode: "default" }, { label: "B", baseMode: "custom" }] });
  });

  it("shows each test's state and the verdict chips of its proposed calls", () => {
    create.data = { groupId: "0190a0a0-0000-7000-8000-0000000000ff", tests: [{ id: "t1", label: "A" }, { id: "t2", label: "B" }] };
    tests.set("t1", view({ id: "t1", state: "running" }));
    tests.set("t2", view({ id: "t2", label: "B", config: { baseMode: "off" }, result: { text: "I will delete them.", durationMs: 12, outputTokens: 9, toolCalls: [
      { name: "terminal.exec", input: {}, verdict: "would_ask_approval", reason: "An approval policy asks the owner first." },
      { name: "fs.delete", input: {}, verdict: "would_be_denied", reason: "no grant" },
      { name: "clock.now", input: {}, verdict: "will_run" },
    ] } }));
    render(<PromptTestPanel agentId="a" hasCustom={false} />);
    expect(within(screen.getByTestId("prompt-test-A")).getByTestId("test-state").textContent).toBe("Running…");
    const b = within(screen.getByTestId("prompt-test-B"));
    expect(b.getByTestId("test-text").textContent).toBe("I will delete them.");
    expect(b.getAllByTestId("verdict-chip").map((c) => c.textContent)).toEqual(["would ask for approval", "would be denied", "would run"]);
    expect(b.getByText(/Nothing was run and nothing was saved/)).toBeTruthy();
  });

  it("a failed test shows its error; an expired one says so", () => {
    const { unmount } = render(<TestResultView test={view({ state: "failed", error: { code: "TIMEOUT", message: "did not finish" } })} />);
    expect(screen.getByRole("alert").textContent).toContain("TIMEOUT");
    unmount();
    create.data = { groupId: "0190a0a0-0000-7000-8000-0000000000ff", tests: [{ id: "gone", label: "A" }] };
    tests.set("gone", null);
    render(<PromptTestPanel agentId="a" hasCustom={false} />);
    expect(screen.getByTestId("test-expired")).toBeTruthy();
  });
});
