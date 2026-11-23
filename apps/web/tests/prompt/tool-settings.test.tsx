// @vitest-environment jsdom
import type { AgentPromptSettings } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/shared/api/client";

const save = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
const tools = {
  data: [
    { id: "1", key: "mcp.docs.search", name: "Search docs", description: "d", kind: "mcp", resourceType: null, capability: null, enabled: true, group: "integration:i1" },
    { id: "2", key: "mcp.docs.read", name: "Read docs", description: "d", kind: "mcp", resourceType: null, capability: null, enabled: true, group: "integration:i1" },
    { id: "3", key: "fs.read", name: "Read file", description: "d", kind: "resource", resourceType: "folder", capability: null, enabled: true, group: "type:folder" },
  ],
};
vi.mock("../../src/features/prompt/api", () => ({ useSavePromptSettings: () => save }));
vi.mock("../../src/features/agents/api", () => ({ useTools: () => tools }));

import { ToolSettings } from "../../src/features/prompt/tool-settings";

afterEach(cleanup);
beforeEach(() => { save.mutate.mockReset(); save.isError = false; save.error = null; });

const toolsOf = (over: Partial<AgentPromptSettings["tools"]> = {}): AgentPromptSettings["tools"] => ({ selectionEnabled: true, limitCount: 12, limitTokens: 1500, pinned: [], ...over });

describe("tool settings", () => {
  it("the selection switch saves the toggled value", () => {
    render(<ToolSettings agentId="a" tools={toolsOf()} />);
    fireEvent.click(screen.getByRole("switch", { name: /Choose the tools/ }));
    expect(save.mutate).toHaveBeenCalledWith({ tools: { selectionEnabled: false } });
  });

  it("limit inputs show ranges and save valid values only", () => {
    render(<ToolSettings agentId="a" tools={toolsOf()} />);
    const count = screen.getByLabelText<HTMLInputElement>(/Tool count limit/);
    const tokens = screen.getByLabelText<HTMLInputElement>(/Tool token limit/);
    expect(count.min).toBe("1"); expect(count.max).toBe("64");
    expect(tokens.min).toBe("200"); expect(tokens.max).toBe("20000");
    fireEvent.change(count, { target: { value: "99" } });
    fireEvent.submit(screen.getByRole("form", { name: "Tool limits" }));
    expect(save.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/1 and 64/);
    fireEvent.change(count, { target: { value: "20" } });
    fireEvent.change(tokens, { target: { value: "3000" } });
    fireEvent.submit(screen.getByRole("form", { name: "Tool limits" }));
    expect(save.mutate).toHaveBeenCalledWith({ tools: { limitCount: 20, limitTokens: 3000 } });
  });

  it("the pins picker is grouped by `group` and saves the pinned keys", () => {
    render(<ToolSettings agentId="a" tools={toolsOf({ pinned: ["fs.read"] })} />);
    const g = screen.getByRole("group", { name: "integration:i1" });
    expect(within(g).getAllByRole("checkbox")).toHaveLength(2);
    expect((screen.getByRole<HTMLInputElement>("checkbox", { name: /Read file/ })).checked).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Search docs/ }));
    expect(save.mutate).toHaveBeenCalledWith({ tools: { pinned: ["fs.read", "mcp.docs.search"] } });
  });

  it("shows a server validation error", () => {
    save.isError = true;
    save.error = new ApiError({ status: 400, code: "VALIDATION_FAILED", message: "unknown tool key" });
    render(<ToolSettings agentId="a" tools={toolsOf()} />);
    expect(screen.getByText(/unknown tool key/)).toBeTruthy();
  });
});
