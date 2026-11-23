// @vitest-environment jsdom
import type { IntegrationDetail } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const patch = { mutate: vi.fn(), isPending: false, isError: false, error: null as unknown };
vi.mock("../../src/features/integrations/api", () => ({
  usePatchIntegration: () => patch,
  useIntegration: () => ({}), useIntegrations: () => ({}), useRefreshIntegration: () => ({}), useRegisterIntegration: () => ({}), useRemoveIntegration: () => ({}),
  useGrantToolToAgent: () => ({}), useRevokeToolGrant: () => ({}), useSetToolApproval: () => ({}), useToggleTool: () => ({}),
}));
vi.mock("../../src/features/agents/api", () => ({ useAgents: () => ({}) }));

import { SelfDescription } from "../../src/features/integrations/integrations-page";

afterEach(() => { cleanup(); patch.mutate.mockReset(); });

const detail = (over: Partial<NonNullable<IntegrationDetail["selfDescription"]>> = {}, note: string | null = null): IntegrationDetail => ({
  id: "0190a0a0-0000-7000-8000-000000000001", name: "Billing", kind: "mcp_streamable_http", url: "http://127.0.0.1:1/mcp", status: "connected", statusReason: null, hasAuth: false,
  toolCount: 2, resourceId: "0190a0a0-0000-7000-8000-000000000002", lastCheckedAt: null, usageNote: note, createdAt: "2026-11-23T00:00:00.000Z", tools: [],
  selfDescription: { serverInstructions: "Manages invoices and customers.", derivedLine: "Manages invoices and customers.", useServerDescription: true, describedAt: "2026-11-23T10:00:00.000Z", ...over },
});

describe("integration self description (FR-025/026)", () => {
  it("shows the server's description marked as coming from the server, with the full text on request", () => {
    render(<SelfDescription detail={detail()} />);
    expect(screen.getByText("From the server")).toBeTruthy();
    expect(screen.getByTestId("derived-line").textContent).toMatch(/Manages invoices and customers\./);
    expect(screen.getByTestId("derived-line").textContent).toMatch(/server's own words/);
    expect(screen.getByTestId("server-instructions").textContent).toBe("Manages invoices and customers.");
  });

  it("says so when the server described nothing", () => {
    render(<SelfDescription detail={detail({ derivedLine: null, serverInstructions: null, describedAt: null })} />);
    expect(screen.getByTestId("no-description")).toBeTruthy();
    expect(screen.queryByTestId("derived-line")).toBeNull();
  });

  it("the switch sends useServerDescription", () => {
    render(<SelfDescription detail={detail()} />);
    const sw = screen.getByRole<HTMLInputElement>("switch", { name: /Use the server's description/ });
    expect(sw.checked).toBe(true);
    fireEvent.click(sw);
    expect(patch.mutate).toHaveBeenCalledWith({ useServerDescription: false });
  });

  it("the note field saves the owner's note through the same patch", () => {
    render(<SelfDescription detail={detail({}, "use for invoices only")} />);
    const field = screen.getByLabelText<HTMLTextAreaElement>("When should an agent use this?");
    expect(field.value).toBe("use for invoices only");
    fireEvent.change(field, { target: { value: "invoices and credit notes" } });
    fireEvent.submit(screen.getByRole("form", { name: "Usage note" }));
    expect(patch.mutate).toHaveBeenCalledWith({ usageNote: "invoices and credit notes" });
  });
});
