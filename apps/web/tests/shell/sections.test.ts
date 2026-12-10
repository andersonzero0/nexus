import { describe, expect, it } from "vitest";
import { PLACES, placeOf } from "../../src/app/sections";

describe("places", () => {
  it("are exactly the six, in order", () => {
    expect(PLACES.map((p) => p.label)).toEqual(["Home", "Inbox", "Agents", "Machines", "Activity", "Settings"]);
  });

  it("keep today's page names as tab labels (the e2e suite clicks them by name)", () => {
    const tabs = PLACES.flatMap((p) => p.tabs ?? []).map((t) => t.label);
    expect(tabs).toEqual(["Environments", "Resources", "Host access", "Integrations", "Executions", "Audit", "Settings", "Providers"]);
  });
});

describe("placeOf", () => {
  it.each([
    ["/", "home"],
    ["/map", "home"],
    ["/c/0193a5a0-7c1e-7b2a-9d3e-1a2b3c4d5e6f", "home"],
    ["/approvals", "inbox"],
    ["/agents", "agents"],
    ["/environments", "machines"],
    ["/resources", "machines"],
    ["/host", "machines"],
    ["/integrations", "machines"],
    ["/executions", "activity"],
    ["/executions/0193-abc", "activity"],
    ["/audit", "activity"],
    ["/settings", "settings"],
    ["/providers", "settings"],
    ["/nope", "home"],
  ])("%s → %s", (path, place) => {
    expect(placeOf(path)).toBe(place);
  });
});
