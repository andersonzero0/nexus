// @vitest-environment jsdom
import type { QualityView } from "@nexus/contracts";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const q = { data: undefined as QualityView | undefined, isPending: false, isError: false, error: null as unknown, refetch: vi.fn() };
const seen: Array<{ from: string; to: string }> = [];
vi.mock("../../src/features/quality/api", () => ({ useAgentQuality: (_id: string, p: { from: string; to: string }) => { seen.push(p); return q; } }));

import { periodOf, QualityTab } from "../../src/features/quality/quality-tab";

afterEach(() => { cleanup(); seen.length = 0; });

const r = (runs: number, name = 0, labelInvented = 0) => ({
  runs,
  nameRejection: { count: name, rate: runs === 0 ? null : name / runs },
  endedAfterFailure: { count: 0, rate: runs === 0 ? null : 0 },
  recovered: { count: 0, rate: runs === 0 ? null : 0 },
  permissionDenied: { count: 0, rate: runs === 0 ? null : 0 },
  labels: { invented: { count: labelInvented, rate: runs === 0 ? null : labelInvented / runs }, doneWithoutDoing: { count: 0, rate: runs === 0 ? null : 0 }, beyondRequest: { count: 0, rate: runs === 0 ? null : 0 }, other: { count: 0, rate: runs === 0 ? null : 0 } },
});
const view = (): QualityView => ({
  period: { from: "2026-10-25", to: "2026-11-23" },
  totals: r(20, 5, 2),
  byBase: [{ ...r(10, 4), baseMode: "default", baseVersion: 1 }, { ...r(10, 1, 2), baseMode: "default", baseVersion: 2 }],
  byModel: [{ ...r(20, 5, 2), modelId: "qwen2.5:3b" }],
  current: { baseMode: "default", baseVersion: 2 },
  comparison: { current: r(10, 1, 2), previous: r(10, 4), previousVersion: 1 },
});

describe("quality tab", () => {
  it("shows rates per signal and label, split by base version and model, with current against previous", () => {
    q.data = view();
    render(<QualityTab agentId="a" />);
    const totals = screen.getByRole("table", { name: "All runs" });
    expect(within(totals).getByText("5 (25%)")).toBeTruthy();
    expect(screen.getByRole("table", { name: "By base prompt" }).textContent).toContain("default v1");
    expect(screen.getByRole("table", { name: "By base prompt" }).textContent).toContain("default v2");
    expect(screen.getByRole("table", { name: "By model" }).textContent).toContain("qwen2.5:3b");
    const cmp = screen.getByTestId("quality-comparison");
    expect(cmp.textContent).toContain("Current: default v2 against v1");
    expect(cmp.textContent).toContain("Previous (v1)");
    expect(within(cmp).getByText("4 (40%)")).toBeTruthy();
  });

  it("the period picker changes the requested range", () => {
    q.data = view();
    render(<QualityTab agentId="a" />);
    const first = seen.at(-1);
    fireEvent.change(screen.getByLabelText("Period"), { target: { value: "7" } });
    const last = seen.at(-1);
    expect(last?.to).toBe(first?.to);
    expect((Date.parse(last?.to ?? "") - Date.parse(last?.from ?? "")) / 86_400_000).toBe(6);
    expect((Date.parse(first?.to ?? "") - Date.parse(first?.from ?? "")) / 86_400_000).toBe(29);
  });

  it("an empty period says so and shows no table", () => {
    q.data = { ...view(), totals: r(0), byBase: [], byModel: [], current: null, comparison: null };
    render(<QualityTab agentId="a" />);
    expect(screen.getByText("No finished runs in this period")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("periodOf counts inclusive days", () => {
    expect(periodOf(7, new Date("2026-11-23T12:00:00Z"))).toEqual({ from: "2026-11-17", to: "2026-11-23" });
  });
});
