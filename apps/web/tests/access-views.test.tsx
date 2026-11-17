// @vitest-environment jsdom
import type { AgentAccess, ResourceDetail } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/features/permissions/api", () => ({
  useRevokeGrant: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  useCreateGrant: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
  usePatchGrant: () => ({ mutate: vi.fn(), isPending: false, isError: false, error: null }),
}));

import { AccessSummary } from "../src/features/agents/access-view";
import { ResourceAgents } from "../src/features/resources/resource-detail";

afterEach(cleanup);

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const access: AgentAccess = {
  tools: [
    { key: "clock.now", kind: "global", usable: true, reason: null },
    { key: "desktop.screenshot", kind: "resource", usable: true, reason: null },
    { key: "desktop.mouse", kind: "resource", usable: false, reason: "no permission grant for desktop.input" },
  ],
  resources: [
    { resource: { id: U(1), name: "Research Desktop", type: "desktop", status: "available" }, grant: { id: U(2), restrictions: null }, capabilities: ["desktop.view"], toolsUsable: ["desktop.screenshot"] },
    { resource: { id: U(3), name: "Research Browser", type: "browser", status: "unavailable" }, grant: { id: U(4), restrictions: { urlAllow: ["*.example.com"] } }, capabilities: ["browser.read", "browser.interact"], toolsUsable: [] },
  ],
  warnings: ["Research Browser: unavailable; calls on it are held until it is available again"],
};

describe("agent access view (US3-AS6, FR-039)", () => {
  it("shows authorized resources with granted capabilities, restrictions and usable tools together", () => {
    render(<AccessSummary access={access} onGrant={() => undefined} onEdit={() => undefined} />);
    const rows = screen.getAllByTestId("access-resource");
    expect(rows).toHaveLength(2);
    const desk = within(rows[0] as HTMLElement);
    expect(desk.getByText("Research Desktop")).toBeTruthy();
    expect(desk.getByText(/See the screen · read only/)).toBeTruthy();
    expect(desk.getByText(/Usable tools: desktop.screenshot/)).toBeTruthy();
    const br = within(rows[1] as HTMLElement);
    expect(br.getByText(/Click, type and select on pages · changes things/)).toBeTruthy();
    expect(br.getByText(/Limits: only \*\.example\.com/)).toBeTruthy();
    expect(br.getByText("unavailable")).toBeTruthy();
  });

  it("keeps global and resource tools in separate groups and says why a tool is unusable", () => {
    render(<AccessSummary access={access} onGrant={() => undefined} onEdit={() => undefined} />);
    const global = within(screen.getByRole("group", { name: "Works anywhere" }));
    expect(global.getByText("clock.now")).toBeTruthy();
    const resource = within(screen.getByRole("group", { name: "Needs a grant on a resource" }));
    expect(resource.getByText("desktop.mouse")).toBeTruthy();
    expect(resource.getByText("no permission grant for desktop.input")).toBeTruthy();
    const mouse = screen.getAllByTestId("access-tool").find((el) => el.textContent.includes("desktop.mouse"));
    expect(mouse?.getAttribute("data-usable")).toBe("false");
  });

  it("announces warnings and offers to grant and to change a grant", () => {
    const onGrant = vi.fn();
    const onEdit = vi.fn();
    render(<AccessSummary access={access} onGrant={onGrant} onEdit={onEdit} />);
    expect(screen.getByRole("alert").textContent).toContain("calls on it are held");
    fireEvent.click(screen.getByRole("button", { name: "Give access to a resource" }));
    expect(onGrant).toHaveBeenCalledOnce();
    fireEvent.click(within(screen.getAllByTestId("access-resource")[1] as HTMLElement).getByRole("button", { name: "Change" }));
    expect(onEdit).toHaveBeenCalledWith({ id: U(4), agentId: "", resourceId: U(3), capabilities: ["browser.read", "browser.interact"], restrictions: { urlAllow: ["*.example.com"] } });
  });

  it("says plainly when the agent has no resource access", () => {
    render(<AccessSummary access={{ ...access, resources: [], warnings: [] }} onGrant={() => undefined} onEdit={() => undefined} />);
    expect(screen.getByTestId("no-resources").textContent).toContain("No resource access");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("revoking takes two presses", () => {
    render(<AccessSummary access={access} onGrant={() => undefined} onEdit={() => undefined} />);
    const first = within(screen.getAllByTestId("access-resource")[0] as HTMLElement);
    fireEvent.click(first.getByRole("button", { name: "Revoke" }));
    expect(first.getByRole("button", { name: /Confirm: revoke now/ })).toBeTruthy();
    fireEvent.click(first.getByRole("button", { name: "Keep" }));
    expect(first.getByRole("button", { name: "Revoke" })).toBeTruthy();
  });
});

const detail: ResourceDetail = {
  id: U(1), type: "browser", originKind: "environment", originId: U(9), name: "Research Browser", status: "available", exclusive: true,
  capabilities: ["browser.navigate", "browser.read", "browser.interact"], agentCount: 2, createdAt: "2026-01-01T00:00:00.000Z", config: {}, heldByUser: false,
  agents: [
    { grantId: U(20), agent: { id: U(10), name: "Reader" }, capabilities: ["browser.read"], restrictions: null },
    { grantId: U(21), agent: { id: U(11), name: "Driver" }, capabilities: ["browser.navigate", "browser.interact"], restrictions: { urlDeny: ["bad.example.com"] } },
  ],
};

describe("resource detail (US3-AS5)", () => {
  it("lists each agent with its capabilities and limits", () => {
    render(<ResourceAgents resource={detail} onGrant={() => undefined} onEdit={() => undefined} />);
    const rows = screen.getAllByTestId("resource-agent");
    expect(rows.map((r) => within(r).getByText(/Reader|Driver/).textContent)).toEqual(["Reader", "Driver"]);
    expect(within(rows[0] as HTMLElement).getByText(/Read pages · read only/)).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText(/Click, type and select on pages · changes things/)).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText(/Limits: never bad\.example\.com/)).toBeTruthy();
  });

  it("offers to give another agent access and says when nobody has it", () => {
    const onGrant = vi.fn();
    const { rerender } = render(<ResourceAgents resource={detail} onGrant={onGrant} onEdit={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Give an agent access" }));
    expect(onGrant).toHaveBeenCalledOnce();
    rerender(<ResourceAgents resource={{ ...detail, agents: [], agentCount: 0 }} onGrant={onGrant} onEdit={() => undefined} />);
    expect(screen.getByTestId("no-agents").textContent).toContain("No agent can use this resource");
  });

  it("change passes the grant id so the right grant is replaced", () => {
    const onEdit = vi.fn();
    render(<ResourceAgents resource={detail} onGrant={() => undefined} onEdit={onEdit} />);
    fireEvent.click(within(screen.getAllByTestId("resource-agent")[1] as HTMLElement).getByRole("button", { name: "Change" }));
    expect(onEdit).toHaveBeenCalledWith({ id: U(21), agentId: U(11), resourceId: U(1), capabilities: ["browser.navigate", "browser.interact"], restrictions: { urlDeny: ["bad.example.com"] } });
  });
});
