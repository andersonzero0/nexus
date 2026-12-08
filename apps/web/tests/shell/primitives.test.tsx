// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoxedList, BoxedRow } from "../../src/shared/ui/boxed-list";
import { HeaderBar } from "../../src/shared/ui/header-bar";
import { SectionTabs } from "../../src/shared/ui/section-tabs";
import { renderAt } from "./router-helper";

afterEach(cleanup);

describe("HeaderBar", () => {
  it("renders start, title and end slots in that order inside a header", async () => {
    await renderAt("/", <HeaderBar start={<span>S</span>} title="Agents" end={<span>E</span>} />);
    const header = document.querySelector("header");
    expect(header).not.toBeNull();
    expect(header?.textContent).toBe("SAgentsE");
  });
});

describe("BoxedList", () => {
  it("shows the group label and exposes each row as a list item", async () => {
    await renderAt("/", (
      <BoxedList label="Needs you">
        <BoxedRow title="One" />
        <BoxedRow title="Two" />
      </BoxedList>
    ));
    expect(screen.getByRole("heading", { name: "Needs you" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("list")).toBeTruthy();
  });

  it("keeps a very long title as the accessible name and truncates it visually", async () => {
    const long = "x".repeat(120);
    await renderAt("/", <BoxedList><BoxedRow title={long} onPress={() => undefined} /></BoxedList>);
    const button = screen.getByRole("button", { name: long });
    expect(button.querySelector(".truncate")).not.toBeNull();
  });

  it("renders a link when `to` is set", async () => {
    await renderAt("/", <BoxedList><BoxedRow title="Agents" to="/agents" /></BoxedList>);
    expect(screen.getByRole("link", { name: "Agents" }).getAttribute("href")).toBe("/agents");
  });

  it("calls onPress once on click", async () => {
    const onPress = vi.fn();
    await renderAt("/", <BoxedList><BoxedRow title="Go" onPress={onPress} /></BoxedList>);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});

const TABS = [
  { to: "/environments", label: "Environments" },
  { to: "/resources", label: "Resources" },
  { to: "/executions", label: "Executions" },
] as const;

describe("SectionTabs", () => {
  it("marks only the current tab and is not the Main landmark", async () => {
    await renderAt("/resources", <SectionTabs label="Machines sections" tabs={TABS} />);
    expect(screen.getByRole("navigation", { name: "Machines sections" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Resources" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Environments" }).getAttribute("aria-current")).toBeNull();
  });

  it("treats a nested path as its parent tab", async () => {
    await renderAt("/executions/abc", <SectionTabs label="Activity sections" tabs={TABS} />);
    expect(screen.getByRole("link", { name: "Executions" }).getAttribute("aria-current")).toBe("page");
  });
});
