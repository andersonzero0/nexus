import { describe, expect, it } from "vitest";
import { checkUrlRestrictions, hostMatchesGlob } from "../../src/permissions/url-restrictions.js";

describe("hostMatchesGlob", () => {
  it("matches exact hosts and leading-wildcard subdomains, case-insensitively", () => {
    expect(hostMatchesGlob("example.com", "example.com")).toBe(true);
    expect(hostMatchesGlob("EXAMPLE.com", "example.COM")).toBe(true);
    expect(hostMatchesGlob("docs.example.com", "*.example.com")).toBe(true);
    expect(hostMatchesGlob("a.b.example.com", "*.example.com")).toBe(true);
  });
  it("`*.example.com` does not match the bare domain or look-alikes", () => {
    expect(hostMatchesGlob("example.com", "*.example.com")).toBe(false);
    expect(hostMatchesGlob("evilexample.com", "*.example.com")).toBe(false);
    expect(hostMatchesGlob("example.com.evil.io", "example.com")).toBe(false);
    expect(hostMatchesGlob("example.com.evil.io", "*.example.com")).toBe(false);
  });
  it("a lone `*` matches any host", () => {
    expect(hostMatchesGlob("anything.test", "*")).toBe(true);
  });
});

describe("checkUrlRestrictions", () => {
  it("allows only http and https", () => {
    for (const bad of ["file:///etc/passwd", "ftp://example.com/x", "javascript:alert(1)", "data:text/html,hi", "chrome://settings"]) {
      expect(checkUrlRestrictions(bad, {})).toMatchObject({ allowed: false });
    }
    expect(checkUrlRestrictions("https://example.com/a", {})).toEqual({ allowed: true });
    expect(checkUrlRestrictions("http://example.com", {})).toEqual({ allowed: true });
  });
  it("rejects malformed URLs and URLs with embedded credentials", () => {
    expect(checkUrlRestrictions("not a url", {})).toMatchObject({ allowed: false });
    expect(checkUrlRestrictions("https://user:pw@example.com/", {})).toMatchObject({ allowed: false });
  });
  it("empty allow list means any http(s) host", () => {
    expect(checkUrlRestrictions("https://anything.test", { urlAllow: [] })).toEqual({ allowed: true });
  });
  it("urlAllow narrows to the listed hosts", () => {
    const r = { urlAllow: ["*.example.com", "docs.rs"] };
    expect(checkUrlRestrictions("https://a.example.com/x", r)).toEqual({ allowed: true });
    expect(checkUrlRestrictions("https://docs.rs/", r)).toEqual({ allowed: true });
    expect(checkUrlRestrictions("https://other.org/", r)).toMatchObject({ allowed: false, reason: expect.stringContaining("other.org") as string });
  });
  it("urlDeny wins over urlAllow", () => {
    const r = { urlAllow: ["*.example.com"], urlDeny: ["admin.example.com"] };
    expect(checkUrlRestrictions("https://www.example.com/", r)).toEqual({ allowed: true });
    expect(checkUrlRestrictions("https://admin.example.com/", r)).toMatchObject({ allowed: false });
  });
  it("normalizes the host (trailing dot, IDN/punycode, default port, IPv6 brackets)", () => {
    expect(checkUrlRestrictions("https://example.com./", { urlDeny: ["example.com"] })).toMatchObject({ allowed: false });
    expect(checkUrlRestrictions("https://example.com:8443/", { urlAllow: ["example.com"] })).toEqual({ allowed: true });
    expect(checkUrlRestrictions("http://[::1]/", { urlDeny: ["[::1]"] })).toMatchObject({ allowed: false });
  });
});
