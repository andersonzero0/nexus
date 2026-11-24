import { describe, expect, it } from "vitest";
import { blockedRequestCode } from "../../src/modules/adapters/browser/browser.adapter.js";

describe("blockedRequestCode", () => {
  it("a host that does not resolve is a network failure, not a permission block", () => {
    expect(blockedRequestCode("host www.megaupload.com could not be resolved")).toBe("HOST_UNRESOLVED");
  });
  it("a policy block keeps URL_NOT_ALLOWED", () => {
    expect(blockedRequestCode("host forbidden.example is not in this grant's allowed hosts")).toBe("URL_NOT_ALLOWED");
    expect(blockedRequestCode("address 10.0.0.1 is internal")).toBe("URL_NOT_ALLOWED");
  });
});
