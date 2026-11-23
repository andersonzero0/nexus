// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a> }));

import { MessageList } from "../../src/features/conversations/message-list";
import { projectChat } from "../../src/features/conversations/model/project";

afterEach(cleanup);
const base = { hasOlder: false, loadingOlder: false, onLoadOlder: () => undefined };

describe("platform note (FR-048)", () => {
  it("renders as a platform note, not as something the agent said", () => {
    render(<MessageList {...base} entries={[
      { kind: "agent", key: "a", turnId: "t", text: "I could not do it.", at: "2026-01-01T10:00:00.000Z" },
      { kind: "platform_note", key: "p", turnId: "t", noteKind: "failure", code: "TOOL_ERROR", text: "Platform note: your last action failed (TOOL_ERROR). Try another way, or tell the owner that the work is not done.", at: "2026-01-01T10:00:01.000Z" },
      { kind: "platform_note", key: "q", turnId: "t", noteKind: "denial", code: "APPROVAL_REJECTED", text: "Platform note: the owner denied that action (APPROVAL_REJECTED). Do not try it again. Tell the owner what was not done.", at: "2026-01-01T10:00:02.000Z" },
    ]} />);
    expect(screen.getAllByTestId("agent-message")).toHaveLength(1);
    const notes = screen.getAllByTestId("platform-note");
    expect(notes).toHaveLength(2);
    expect(notes[0]?.getAttribute("data-kind")).toBe("failure");
    expect(notes[0]?.textContent).toMatch(/Platform note.*reminded.*TOOL_ERROR/);
    expect(notes[1]?.textContent).toMatch(/told not to try that action again.*APPROVAL_REJECTED/);
    expect(screen.queryByText(/Teach this/)).toBeNull(); // only the agent's own messages can be taught
  });

  it("the projection turns the platform.reminder event into that entry, in order", () => {
    const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const ev = (seq: number, actor: string, type: string, payload: unknown) => ({ id: U(seq), executionId: U(100), seq, at: `2026-01-01T10:00:0${String(seq)}.000Z`, actor, type, payload });
    const turn = { id: U(100), number: 1, kind: "reply", state: "completed", events: [ev(1, "agent", "agent.message", { text: "done?" }), ev(2, "platform", "platform.reminder", { kind: "failure", code: "TOOL_ERROR", text: "Platform note: x" })] };
    const entries = projectChat({ turns: [turn as never], events: [] });
    expect(entries.map((e) => e.kind)).toEqual(["agent", "platform_note"]);
    expect(entries[1]).toMatchObject({ kind: "platform_note", noteKind: "failure", code: "TOOL_ERROR", turnId: U(100) });
  });
});
