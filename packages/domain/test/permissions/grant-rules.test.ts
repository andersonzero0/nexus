import { describe, expect, it } from "vitest";
import { validateGrantCapabilities, validateGrantRestrictions } from "../../src/permissions/grant-rules.js";

describe("validateGrantRestrictions", () => {
  it("accepts well-formed restrictions for the matching type", () => {
    expect(validateGrantRestrictions("browser", { urlAllow: ["*.example.com", "example.org"], urlDeny: ["bad.example.com"], allowInternal: false })).toEqual([]);
    expect(validateGrantRestrictions("filesystem", { paths: ["docs", "src/app"] })).toEqual([]);
    expect(validateGrantRestrictions("terminal", { commands: [{ path: "git", argsPattern: "status|log" }] })).toEqual([]);
    expect(validateGrantRestrictions("desktop", {})).toEqual([]);
  });

  it("rejects malformed host globs so a deny rule is never inert", () => {
    const issues = validateGrantRestrictions("browser", { urlDeny: ["*.", "a*b.com", "ok.example"], urlAllow: ["http://x.com"] });
    expect(issues.map((i) => i.path).sort()).toEqual(["restrictions.urlAllow[0]", "restrictions.urlDeny[0]", "restrictions.urlDeny[1]"]);
  });

  it("rejects restrictions that do not apply to the resource type", () => {
    expect(validateGrantRestrictions("desktop", { urlAllow: ["a.com"] })).toHaveLength(1);
    expect(validateGrantRestrictions("browser", { paths: ["docs"] })).toHaveLength(1);
    expect(validateGrantRestrictions(null, { commands: [] })).toHaveLength(1);
  });

  it("rejects unsafe paths and bad regexes", () => {
    expect(validateGrantRestrictions("filesystem", { paths: ["../x", "/abs", "a\\b", "ok"] })).toHaveLength(3);
    expect(validateGrantRestrictions("terminal", { commands: [{ path: "git", argsPattern: "(" }] })).toHaveLength(1);
  });
});

describe("validateGrantCapabilities", () => {
  const browser = { type: "browser" as const, capabilities: ["browser.navigate", "browser.read"] };
  it("accepts a subset of the resource's capabilities", () => {
    expect(validateGrantCapabilities(browser, ["browser.read"])).toEqual([]);
  });
  it("rejects unknown, foreign-type, unexposed and duplicate capabilities", () => {
    expect(validateGrantCapabilities(browser, ["browser.teleport"])).toHaveLength(1);
    expect(validateGrantCapabilities(browser, ["desktop.view"])).toHaveLength(1);
    expect(validateGrantCapabilities(browser, ["browser.interact"])).toHaveLength(1);
    expect(validateGrantCapabilities(browser, ["browser.read", "browser.read"])).toHaveLength(1);
  });
  it("tool grants take only mcp.invoke", () => {
    expect(validateGrantCapabilities(null, ["mcp.invoke"])).toEqual([]);
    expect(validateGrantCapabilities(null, ["browser.read"])).toHaveLength(1);
  });
});
