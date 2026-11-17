import { describe, expect, it } from "vitest";
import { capabilityRows, describeRestrictions, emptyRestrictionForm, restrictionFieldsFor, restrictionsFromForm, restrictionsToForm, summarizeCapabilities } from "../src/features/permissions/grant-model";

describe("capabilityRows", () => {
  it("offers only what the resource exposes, read-only first, with sensitivity and approval hints", () => {
    const rows = capabilityRows("browser", ["browser.interact", "browser.read", "browser.download", "browser.navigate"]);
    expect(rows.map((r) => r.key)).toEqual(["browser.navigate", "browser.read", "browser.interact", "browser.download"]);
    expect(rows.filter((r) => r.access === "read").map((r) => r.key)).toEqual(["browser.navigate", "browser.read"]);
    expect(rows.find((r) => r.key === "browser.download")).toMatchObject({ access: "write", sensitivity: "high", asksApproval: true });
  });
  it("never offers a capability of another type or one the resource does not expose", () => {
    expect(capabilityRows("desktop", ["desktop.view", "browser.read"]).map((r) => r.key)).toEqual(["desktop.view"]);
    expect(capabilityRows("desktop", [])).toEqual([]);
  });
});

describe("restrictions form", () => {
  it("shows only the inputs that apply to the resource type", () => {
    expect(restrictionFieldsFor("browser")).toEqual(["urlAllow", "urlDeny", "allowInternal"]);
    expect(restrictionFieldsFor("filesystem")).toEqual(["paths"]);
    expect(restrictionFieldsFor("terminal")).toEqual(["commands"]);
    expect(restrictionFieldsFor("desktop")).toEqual([]);
  });

  it("turns text into restrictions and drops empties (no restrictions = undefined)", () => {
    expect(restrictionsFromForm("browser", emptyRestrictionForm())).toBeUndefined();
    const f = { ...emptyRestrictionForm(), urlAllow: " *.example.com\n\nexample.org, docs.example.net ", urlDeny: "bad.example.com", allowInternal: true };
    expect(restrictionsFromForm("browser", f)).toEqual({ urlAllow: ["*.example.com", "example.org", "docs.example.net"], urlDeny: ["bad.example.com"], allowInternal: true });
  });

  it("ignores fields that do not apply to the type, even if text lingers from another resource", () => {
    const f = { ...emptyRestrictionForm(), urlAllow: "a.com", paths: "docs" };
    expect(restrictionsFromForm("filesystem", f)).toEqual({ paths: ["docs"] });
    expect(restrictionsFromForm("desktop", f)).toBeUndefined();
  });

  it("parses commands with an optional args pattern and round-trips", () => {
    const f = { ...emptyRestrictionForm(), commands: "git :: status|log\nls" };
    const r = restrictionsFromForm("terminal", f);
    expect(r).toEqual({ commands: [{ path: "git", argsPattern: "status|log" }, { path: "ls" }] });
    expect(restrictionsFromForm("terminal", restrictionsToForm(r))).toEqual(r);
  });

  it("round-trips URL restrictions", () => {
    const r = { urlAllow: ["*.example.com"], urlDeny: ["x.example.com"], allowInternal: true };
    expect(restrictionsFromForm("browser", restrictionsToForm(r))).toEqual(r);
  });
});

describe("summaries", () => {
  it("describes restrictions in one line and returns null when there are none", () => {
    expect(describeRestrictions(null)).toBeNull();
    expect(describeRestrictions({})).toBeNull();
    expect(describeRestrictions({ urlAllow: ["*.example.com"], urlDeny: ["bad.example.com"] })).toBe("only *.example.com · never bad.example.com");
  });
  it("counts read, write and high-sensitivity capabilities", () => {
    expect(summarizeCapabilities(["browser.read", "browser.interact", "browser.download"])).toEqual({ read: 1, write: 2, sensitive: 1 });
  });
});
