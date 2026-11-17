// @vitest-environment jsdom
import { ApiError } from "../src/shared/api/client";
import { LINUX_DESKTOP_MANIFEST, type EnvironmentDetail, type EnvironmentTemplate, type LifecycleConfirmation, type ResourceSummary } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => <a href="#x">{children as never}</a> }));

import { invalidationFor, environmentKeys } from "../src/features/environments/api";
import { ConfirmDialog } from "../src/features/environments/confirm-dialog";
import { EnvironmentOverview, Utilization } from "../src/features/environments/detail";
import { buildPatchBody, describeConfirmation, editDefaults, memoryLabel, parseConfirmation, utilizationGauges } from "../src/features/environments/model";
import { NO_FILTERS, ResourceFilters, describeFilterResult, filterResources } from "../src/features/resources/filters";
import { buildManualBody, defaultCapabilities } from "../src/features/resources/manual-form";

beforeAll(() => {
  // jsdom has no <dialog> modal support
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const U = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const template: EnvironmentTemplate = { id: U(1), key: "linux-desktop", name: "Linux desktop", imageStatus: "ready", imageError: null, manifest: LINUX_DESKTOP_MANIFEST };
const env = (over: Partial<EnvironmentDetail> = {}): EnvironmentDetail => ({
  id: U(2), name: "Research", templateId: U(1), templateKey: "linux-desktop", status: "running", statusReason: null, cpuCores: 2, memoryMb: 4096, resolution: { width: 1280, height: 720 }, paramsPending: false,
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  resources: [{ id: U(3), type: "desktop", name: "Research Desktop", status: "available" }], utilization: { cpuPercent: 50, memoryBytes: 2 * 1024 ** 3, memoryLimitBytes: 4 * 1024 ** 3, at: "2026-01-01T00:00:00.000Z" },
  activeExecutions: [], agentsWithAccess: [], ...over,
});
const confirmation = (over: Partial<LifecycleConfirmation> = {}): LifecycleConfirmation => ({
  action: "environment.stop", target: { kind: "environment", id: U(2), name: "Research" },
  affected: { executions: [{ id: U(5), agentName: "Researcher", state: "running" }, { id: U(6), agentName: "Writer", state: "waiting_for_approval" }], agents: [{ id: U(7), name: "Researcher" }, { id: U(8), name: "Writer" }] },
  confirmToken: "tok", expiresAt: "2026-01-01T00:02:00.000Z", ...over,
});

describe("confirmation model (FR-026)", () => {
  it("reads the 409 CONFIRMATION_REQUIRED context, and nothing else", () => {
    const err = new ApiError({ status: 409, code: "CONFIRMATION_REQUIRED", message: "x", context: { ...confirmation() } });
    expect(parseConfirmation(err)?.confirmToken).toBe("tok");
    expect(parseConfirmation(new ApiError({ status: 409, code: "INVALID_TRANSITION", message: "x" }))).toBeUndefined();
    expect(parseConfirmation(new ApiError({ status: 409, code: "CONFIRMATION_REQUIRED", message: "x", context: { affected: {} } }))).toBeUndefined();
    expect(parseConfirmation(new Error("boom"))).toBeUndefined();
  });

  it("says what is in use and what the action does, per action", () => {
    const stop = describeConfirmation("stop", confirmation());
    expect(stop.title).toBe("Stop this environment?");
    expect(stop.summary).toContain("2 tasks are using Research");
    expect(stop.summary).toContain("stopping it makes its resources unavailable");
    expect(stop.executions.map((e) => e.label)).toEqual(["Researcher (running)", "Writer (waiting for approval)"]);
    expect(stop.agentsLosingAccess).toEqual([]);
    expect(describeConfirmation("restart", confirmation()).confirmLabel).toBe("Restart anyway");
    const del = describeConfirmation("delete", confirmation());
    expect(del.agentsLosingAccess).toEqual(["Researcher", "Writer"]);
    expect(del.summary).toContain("removes its desktop");
    const one = describeConfirmation("stop", confirmation({ affected: { executions: [{ id: U(5), agentName: "A", state: "running" }], agents: [] } }));
    expect(one.summary).toContain("1 task is using");
    const res = describeConfirmation("delete", confirmation({ target: { kind: "resource", id: U(9), name: "Build shell" } }));
    expect(res.title).toBe("Delete this resource?");
    expect(res.summary).toContain("revokes every agent's access");
  });
});

describe("confirm dialog", () => {
  const props = { open: true, action: "stop" as const, environmentName: "Research", onConfirm: vi.fn(), onCancel: vi.fn() };

  it("lists the affected tasks and offers the stronger 'anyway' wording", () => {
    render(<ConfirmDialog {...props} confirmation={confirmation()} />);
    const list = screen.getByTestId("affected-executions");
    expect(within(list).getAllByRole("link").map((a) => a.textContent)).toEqual(["Researcher (running)", "Writer (waiting for approval)"]);
    expect(screen.getByRole("alert").textContent).toContain("2 tasks are using Research");
    fireEvent.click(screen.getByRole("button", { name: "Stop anyway" }));
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("delete asks once up front (naming the agents that lose access), then again with the tasks", () => {
    const { rerender } = render(<ConfirmDialog {...props} action="delete" agentsWithAccess={["Researcher"]} />);
    expect(screen.getByRole("heading", { name: "Delete Research?" })).toBeTruthy();
    expect(screen.getByTestId("agents-losing-access").textContent).toContain("Researcher");
    expect(screen.queryByTestId("affected-executions")).toBeNull();
    expect(screen.getByRole("button", { name: "Delete environment" })).toBeTruthy();
    rerender(<ConfirmDialog {...props} action="delete" confirmation={confirmation({ action: "environment.delete" })} />);
    expect(screen.getByRole("heading", { name: "Delete this environment?" })).toBeTruthy();
    expect(screen.getByTestId("agents-losing-access").textContent).toContain("Researcher, Writer");
    expect(screen.getByRole("button", { name: "Delete anyway" })).toBeTruthy();
  });

  it("shows an action error and disables the button while busy", () => {
    render(<ConfirmDialog {...props} confirmation={confirmation()} busy error={new Error("The runtime is down")} />);
    expect(screen.getByText("The runtime is down")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Stop anyway" }).disabled).toBe(true);
  });

  it("a resource delete says it is a resource", () => {
    render(<ConfirmDialog {...props} action="delete" kind="resource" environmentName="Build shell" />);
    expect(screen.getByRole("heading", { name: "Delete Build shell?" })).toBeTruthy();
    expect(screen.getByText(/will be removed from the registry/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete resource" })).toBeTruthy();
  });
});

describe("environment overview (US5-AS3, AS5)", () => {
  it("shows status, parameters, resources and utilization gauges", () => {
    render(<EnvironmentOverview environment={env({ activeExecutions: [{ id: U(5), agentName: "Researcher" }], agentsWithAccess: [{ id: U(7), name: "Researcher" }] })} />);
    expect(screen.getByText("running")).toBeTruthy();
    expect(screen.getByText(/2 CPU · 4 GB · 1280×720/)).toBeTruthy();
    expect(screen.getByTestId("env-resource").textContent).toContain("Research Desktop");
    const meters = screen.getAllByRole("meter");
    expect(meters.map((m) => [m.getAttribute("aria-label"), m.getAttribute("aria-valuenow")])).toEqual([["CPU", "25"], ["Memory", "50"]]);
    expect(within(screen.getByTestId("active-executions")).getByRole("link").textContent).toBe("Researcher");
    expect(screen.getByText(/Agents with access: Researcher/)).toBeTruthy();
  });

  it("says utilization is unavailable when the runtime reports nothing, and not shown when not running", () => {
    const { rerender } = render(<EnvironmentOverview environment={env({ utilization: null })} />);
    expect(screen.getByTestId("utilization-unavailable").textContent).toContain("unavailable");
    expect(screen.queryAllByRole("meter")).toHaveLength(0);
    rerender(<EnvironmentOverview environment={env({ status: "stopped", utilization: null })} />);
    expect(screen.getByTestId("utilization-na")).toBeTruthy();
  });

  it("a failed environment shows its reason and that no resources were registered", () => {
    render(<EnvironmentOverview environment={env({ status: "failed", statusReason: "Not enough capacity: needs 8 CPU / 16384 MB, available 4 CPU / 8192 MB", resources: [], utilization: null })} />);
    expect(screen.getByRole("alert").textContent).toContain("Not enough capacity");
    expect(screen.getByTestId("no-resources").textContent).toContain("None were registered");
  });

  it("explains pending parameter changes", () => {
    render(<EnvironmentOverview environment={env({ paramsPending: true })} />);
    expect(screen.getByTestId("params-pending").textContent).toContain("next time the environment starts");
  });

  it("Utilization alone: gauges are meters with a text value (never colour only)", () => {
    render(<Utilization environment={env()} />);
    expect(screen.getByRole("meter", { name: "Memory" }).getAttribute("aria-valuetext")).toBe("2.0 GB of 4.0 GB");
  });
});

describe("utilization gauges", () => {
  it("scales CPU to the cores the environment has and caps at 100", () => {
    const g = utilizationGauges({ cpuPercent: 300, memoryBytes: 1, memoryLimitBytes: 0, at: "x" }, 2);
    expect(g?.[0]).toMatchObject({ percent: 100, valueText: "300% of 2 cores" });
    expect(g?.[1]?.percent).toBe(0);
    expect(utilizationGauges(null, 2)).toBeUndefined();
    expect(utilizationGauges({ cpuPercent: 10, memoryBytes: 0, memoryLimitBytes: 1, at: "x" }, 1)?.[0]?.valueText).toBe("10% of 1 core");
  });
  it("formats memory", () => {
    expect(memoryLabel(512)).toBe("512 MB");
    expect(memoryLabel(4096)).toBe("4 GB");
  });
});

describe("edit form (FR-024)", () => {
  const current = { name: "Research", cpuCores: 2, memoryMb: 4096, resolution: { width: 1280, height: 720 } };
  const form = editDefaults(current);

  it("an untouched form changes nothing", () => {
    expect(buildPatchBody(template, current, form)).toEqual({ body: {}, paramsChanged: false });
  });
  it("sends only what changed, and says whether parameters (applied on next start) changed", () => {
    expect(buildPatchBody(template, current, { ...form, name: " New name " })).toEqual({ body: { name: "New name" }, paramsChanged: false });
    expect(buildPatchBody(template, current, { ...form, cpuCores: "4", resolution: "1920×1080" })).toEqual({ body: { cpuCores: 4, resolution: { width: 1920, height: 1080 } }, paramsChanged: true });
  });
  it("validates against the template bounds", () => {
    const r = buildPatchBody(template, current, { name: "", cpuCores: "99", memoryMb: "10", resolution: "1x1" });
    expect("errors" in r && Object.keys(r.errors).sort()).toEqual(["cpuCores", "memoryMb", "name", "resolution"]);
  });
});

describe("live deltas", () => {
  it("environment.removed refreshes the list", () => {
    expect(invalidationFor({ type: "environment.removed" })).toEqual([environmentKeys.list]);
    expect(environmentKeys.detail("a")[0]).toBe(environmentKeys.list[0]);
    expect(environmentKeys.logs("a")[0]).toBe(environmentKeys.list[0]);
  });
});

describe("resource filters (T209)", () => {
  const r = (n: number, over: Partial<ResourceSummary>): ResourceSummary => ({ id: U(n), type: "desktop", originKind: "environment", originId: U(2), name: `r${String(n)}`, status: "available", exclusive: true, capabilities: [], agentCount: 0, createdAt: "2026-01-01T00:00:00.000Z", ...over });
  const all = [r(1, {}), r(2, { type: "terminal", status: "unavailable" }), r(3, { type: "terminal", originKind: "manual" }), r(4, { type: "filesystem", originKind: "manual", status: "unavailable" })];

  it("filters by status, type and origin, combined", () => {
    expect(filterResources(all, NO_FILTERS)).toHaveLength(4);
    expect(filterResources(all, { ...NO_FILTERS, status: "unavailable" }).map((x) => x.name)).toEqual(["r2", "r4"]);
    expect(filterResources(all, { ...NO_FILTERS, type: "terminal" }).map((x) => x.name)).toEqual(["r2", "r3"]);
    expect(filterResources(all, { ...NO_FILTERS, origin: "manual", status: "unavailable" }).map((x) => x.name)).toEqual(["r4"]);
    expect(filterResources(all, { status: "unauthorized", type: "", origin: "" })).toEqual([]);
  });
  it("describes the result", () => {
    expect(describeFilterResult(4, 4, NO_FILTERS)).toBe("4 resources");
    expect(describeFilterResult(1, 1, NO_FILTERS)).toBe("1 resource");
    expect(describeFilterResult(2, 4, { ...NO_FILTERS, type: "terminal" })).toBe("2 of 4 resources");
  });
  it("renders selects and reports changes", () => {
    const onChange = vi.fn();
    render(<ResourceFilters value={NO_FILTERS} onChange={onChange} shown={4} total={4} />);
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "unavailable" } });
    expect(onChange).toHaveBeenCalledWith({ status: "unavailable", type: "", origin: "" });
    expect(screen.getByTestId("filter-count").textContent).toBe("4 resources");
  });
});

describe("manual resource form (FR-030)", () => {
  it("builds the request with the environment in config", () => {
    expect(buildManualBody({ type: "terminal", name: " Shell ", environmentId: U(2), capabilities: defaultCapabilities("terminal") })).toEqual({ body: { type: "terminal", name: "Shell", capabilities: ["terminal.exec"], config: { environmentId: U(2) } } });
    expect(defaultCapabilities("filesystem")).toEqual(["fs.read", "fs.write", "fs.delete"]);
  });
  it("requires a name, an environment and at least one capability of the type", () => {
    const r = buildManualBody({ type: "filesystem", name: "", environmentId: "", capabilities: ["terminal.exec"] });
    expect("errors" in r && Object.keys(r.errors).sort()).toEqual(["capabilities", "environmentId", "name"]);
  });
});
