// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { withSection } from "../../src/app/section-page";
import { renderAt } from "./router-helper";

afterEach(cleanup);

describe("withSection", () => {
  it("puts the place's tabs above the page", async () => {
    const Page = withSection("machines", () => <p>body</p>);
    await renderAt("/resources", <Page />);
    const nav = screen.getByRole("navigation", { name: "Machines sections" });
    expect(nav.compareDocumentPosition(screen.getByText("body")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: "Resources" }).getAttribute("aria-current")).toBe("page");
  });

  it("names the Activity sections for a run's detail page", async () => {
    const Page = withSection("activity", () => <p>detail</p>);
    await renderAt("/executions/0193-abc", <Page />);
    expect(screen.getByRole("link", { name: "Executions" }).getAttribute("aria-current")).toBe("page");
  });
});
