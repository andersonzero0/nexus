// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: unknown }) => <a href="#x">{children as never}</a> }));

import { deriveBlocks } from "../../src/features/workspace/model/graph";
import { machineActions } from "../../src/features/workspace/model/machine-actions";
import type { EnvironmentBlock } from "../../src/features/workspace/model/types";
import { MachineActionButtons } from "../../src/features/workspace/nodes/machine-controls";
import { EnvironmentFacts } from "../../src/features/workspace/nodes/environment-node";
import { agent, envDetail, environment, ids, template } from "./fixtures";

afterEach(cleanup);

const blockOf = (over: Parameters<typeof environment>[1] = {}, detail: Parameters<typeof envDetail>[1] = {}): EnvironmentBlock => {
  const env = environment(1, over);
  const b = deriveBlocks({ agents: [agent(1)], efforts: {}, environments: [env], environmentDetails: { [env.id]: envDetail(1, { ...over, ...detail }) }, templates: [template], resources: [] }).find((x): x is EnvironmentBlock => x.kind === "environment");
  if (!b) throw new Error("no machine block");
  return b;
};

describe("machine block facts (T098, FR-020, FR-042)", () => {
  it("live use that the runtime did not report is 'unavailable', never 0", () => {
    render(<EnvironmentFacts block={blockOf({}, { utilization: null })} />);
    expect(screen.getByText("unavailable")).toBeTruthy();
    expect(screen.queryByText(/0 % CPU/)).toBeNull();
  });

  it("reports live CPU and memory when the runtime did", () => {
    render(<EnvironmentFacts block={blockOf({}, { utilization: { cpuPercent: 12.34, memoryBytes: 1024 * 1024 * 900, memoryLimitBytes: 1024 * 1024 * 4096, at: "2026-11-17T12:00:00.000Z" } })} />);
    expect(screen.getByText(/12.3 % CPU · 900 MB/)).toBeTruthy();
  });

  it("a failed machine shows its reason on the block", () => {
    render(<EnvironmentFacts block={blockOf({ status: "failed", statusReason: "Not enough capacity: needs 2 CPU / 4096 MB" })} />);
    expect(screen.getByTestId("machine-failure").textContent).toContain("Not enough capacity");
  });

  it("names who is using the machine, once per agent, and keeps the agents with access for the delete confirmation", () => {
    const b = blockOf({}, { activeExecutions: [{ id: ids.env(9), agentName: "Researcher" }, { id: ids.env(8), agentName: "Researcher" }], agentsWithAccess: [{ id: ids.agent(1), name: "Researcher" }] });
    render(<EnvironmentFacts block={b} />);
    expect(screen.getByTestId("machine-used-by").textContent).toBe("Used by Researcher");
    expect(b.agentsWithAccess).toEqual(["Researcher"]);
  });
});

describe("controls offered per state (T098)", () => {
  const offered = (status: Parameters<typeof machineActions>[0], busy = false): string[] => {
    const { unmount } = render(<MachineActionButtons name="Lab" actions={machineActions(status, busy)} onAction={() => undefined} />);
    const keys = [...document.querySelectorAll<HTMLElement>("[data-action]")].map((e) => e.dataset["action"] ?? "");
    unmount();
    return keys;
  };

  it("Start only when stopped or failed", () => {
    expect(offered("stopped")).toEqual(["start", "edit", "delete"]);
    expect(offered("failed")).toEqual(["start", "edit", "delete"]);
  });
  it("Stop and Restart only when running", () => {
    expect(offered("running")).toEqual(["stop", "restart", "edit", "delete"]);
  });
  it("nothing is offered during a transition, and the block says it is working", () => {
    for (const s of ["creating", "starting", "stopping", "restarting", "deleting"] as const) {
      expect(offered(s), s).toEqual([]);
    }
    render(<MachineActionButtons name="Lab" actions={machineActions("starting")} onAction={() => undefined} />);
    expect(screen.getByTestId("machine-busy")).toBeTruthy();
  });
  it("all controls are off while a request of this block is in flight", () => {
    expect(offered("running", true)).toEqual([]);
  });
  it("a button reports its action", () => {
    const onAction = vi.fn();
    render(<MachineActionButtons name="Lab" actions={machineActions("running")} onAction={onAction} />);
    fireEvent.click(screen.getByRole("button", { name: "Stop Lab" }));
    expect(onAction).toHaveBeenCalledWith("stop");
  });
});
