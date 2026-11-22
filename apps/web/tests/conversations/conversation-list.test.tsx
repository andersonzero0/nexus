// @vitest-environment jsdom
import type { ConversationSummary } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const patch = vi.fn();
const remove = vi.fn();
const listCalls: boolean[] = [];
let items: ConversationSummary[] = [];
vi.mock("../../src/features/conversations/api", () => ({
  useConversationList: (_agentId: string, archived: boolean) => { listCalls.push(archived); return { data: { items: items.filter((c) => c.archived === archived), nextCursor: null }, isPending: false, isError: false }; },
  useCreateConversation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePatchConversation: () => ({ mutate: patch, isPending: false, isError: false, error: null, reset: vi.fn() }),
  useDeleteConversation: () => ({ mutate: remove, isPending: false, isError: false, error: null, reset: vi.fn() }),
}));
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => <a href="#x">{children as never}</a> }));

import { ConversationList } from "../../src/features/conversations/conversation-list";
import { Composer } from "../../src/features/conversations/composer";
import { DeleteConversationDialog, RenameDialog } from "../../src/features/conversations/manage-dialogs";
import { MessageList } from "../../src/features/conversations/message-list";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(() => { cleanup(); patch.mockReset(); remove.mockReset(); listCalls.length = 0; });

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const meter = { usedTokens: 0, windowTokens: null, windowSource: null, limitTokens: null, share: null, suggestHandoff: false, costUsd: 0, costPartial: false, measuredModelId: null } as const;
const conv = (n: number, over: Partial<ConversationSummary> = {}): ConversationSummary => ({
  id: U(n), agent: { id: U(1), name: "Helper", deleted: false }, title: `Chat ${String(n)}`, titleSource: "auto", status: "idle", archived: false,
  createdAt: "2026-01-01T10:00:00.000Z", lastActivityAt: "2026-01-01T10:00:00.000Z", pendingCount: 0, meter, ...over,
});

describe("conversation list", () => {
  it("lists the conversations in the order the server gave, and opens one", () => {
    items = [conv(3), conv(2), conv(1)];
    const onOpen = vi.fn();
    render(<ConversationList agentId={U(1)} canStart onOpen={onOpen} />);
    expect(screen.getAllByTestId("conversation-item").map((i) => i.textContent)).toEqual([expect.stringContaining("Chat 3"), expect.stringContaining("Chat 2"), expect.stringContaining("Chat 1")]);
    fireEvent.click(screen.getAllByTestId("conversation-item")[1] as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith(U(2));
  });

  it("archived conversations are hidden until 'Show archived' is on", () => {
    items = [conv(1), conv(2, { archived: true, title: "Old chat" })];
    render(<ConversationList agentId={U(1)} canStart onOpen={() => undefined} />);
    expect(screen.queryByText("Old chat")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Show archived" }));
    expect(screen.getByText("Old chat")).toBeTruthy();
    expect(screen.queryByText("Chat 1")).toBeNull();
    expect(listCalls).toContain(true);
  });

  it("marks conversations of a deleted agent and tells what is waiting or replying", () => {
    items = [conv(1, { agent: { id: U(1), name: "Helper", deleted: true }, status: "closed" }), conv(2, { status: "replying", pendingCount: 2 })];
    render(<ConversationList agentId={U(1)} canStart={false} startBlockedReason="Enable this agent to talk with it." onOpen={() => undefined} />);
    expect(screen.getAllByTestId("conversation-item")[0]?.textContent).toContain("Agent deleted");
    expect(screen.getAllByTestId("conversation-item")[1]?.textContent).toMatch(/Replying.*2 waiting/);
    expect(screen.getByText("Enable this agent to talk with it.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "New conversation" }).disabled).toBe(true);
  });
});

describe("rename and delete", () => {
  it("rename saves the trimmed title", () => {
    render(<RenameDialog conversationId={U(5)} title="Chat 5" open onClose={() => undefined} />);
    const input = screen.getByLabelText("Title");
    fireEvent.change(input, { target: { value: "  My title  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(patch).toHaveBeenCalledWith({ title: "My title" }, expect.anything());
  });

  it("delete asks for confirmation and deletes only after it", () => {
    const onDeleted = vi.fn();
    const onClose = vi.fn();
    render(<DeleteConversationDialog conversationId={U(5)} title="Chat 5" open onClose={onClose} onDeleted={onDeleted} />);
    const dialog = screen.getByRole("dialog", { name: "Delete conversation?" });
    expect(dialog.textContent).toContain("audit trail");
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete conversation" }));
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("a closed conversation (the agent was deleted)", () => {
  it("disables the input with the explanation, and shows undelivered messages with their text", () => {
    render(<Composer canSend={false} blockedMessage="This agent was deleted; its conversations are read-only" replying={false} onSend={() => Promise.resolve()} />);
    expect(screen.getByTestId<HTMLTextAreaElement>("composer-input").disabled).toBe(true);
    expect(screen.getByTestId("composer-blocked").textContent).toContain("This agent was deleted");
    cleanup();
    render(<MessageList hasOlder={false} loadingOlder={false} onLoadOlder={() => undefined} entries={[{ kind: "not_delivered", key: "n", text: "my waiting message", at: "" }]} />);
    expect(screen.getByTestId("not-delivered").textContent).toContain("my waiting message");
    expect(screen.getByTestId("not-delivered").textContent).toContain("Not delivered: the agent was deleted");
  });
});
