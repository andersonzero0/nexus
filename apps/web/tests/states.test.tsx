// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../src/shared/api/client";
import { EmptyState, ErrorState, LoadingState, QueryState, SuccessState } from "../src/shared/ui/states";

afterEach(cleanup);

describe("state components", () => {
  it("LoadingState is announced politely", () => {
    render(<LoadingState label="Loading agents…" />);
    expect(screen.getByRole("status").textContent).toContain("Loading agents…");
  });
  it("EmptyState explains itself", () => {
    render(<EmptyState title="No agents" description="Create one." />);
    expect(screen.getByRole("heading", { name: "No agents" })).toBeTruthy();
  });
  it("ErrorState is an alert and says plainly when the server is unreachable", () => {
    render(<ErrorState error={new ApiError({ status: 0, code: "NETWORK_ERROR", message: "x" })} />);
    expect(screen.getByRole("alert").textContent).toContain("Cannot reach the NEXUS server");
  });
  it("SuccessState renders", () => {
    render(<SuccessState title="Saved" />);
    expect(screen.getByRole("status").textContent).toContain("Saved");
  });
  const q = (o: object) => ({ data: undefined, error: null, isPending: false, isError: false, refetch: () => Promise.resolve({} as never), ...o });
  it("QueryState walks loading → error → empty → success", () => {
    const empty = { title: "Empty" };
    const { rerender } = render(<QueryState query={q({ isPending: true })} empty={empty}>{() => <p>data</p>}</QueryState>);
    expect(document.querySelector('[data-state="loading"]')).toBeTruthy();
    rerender(<QueryState query={q({ isError: true, error: new Error("boom") })} empty={empty}>{() => <p>data</p>}</QueryState>);
    expect(screen.getByRole("alert").textContent).toContain("boom");
    rerender(<QueryState query={q({ data: [] })} isEmpty={(d: never[]) => d.length === 0} empty={empty}>{() => <p>data</p>}</QueryState>);
    expect(document.querySelector('[data-state="empty"]')).toBeTruthy();
    rerender(<QueryState query={q({ data: [1] })} isEmpty={(d: number[]) => d.length === 0} empty={empty}>{(d) => <p>{d.length} item</p>}</QueryState>);
    expect(screen.getByText("1 item")).toBeTruthy();
  });
});
