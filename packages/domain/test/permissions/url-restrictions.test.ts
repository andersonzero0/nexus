import { describe, expect, it } from "vitest";
import { checkUrlRestrictions, hostMatchesGlob, validateHostGlob } from "../../src/permissions/url-restrictions.js";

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

describe("internal targets are denied by default (SSRF hardening)", () => {
  const blocked = [
    "http://localhost/", "http://127.0.0.1/", "http://127.1/", "http://2130706433/", "http://0x7f.0.0.1/", "http://0.0.0.0/",
    "http://10.1.2.3/", "http://172.16.0.1/", "http://172.31.255.255/", "http://192.168.1.1/", "http://169.254.169.254/latest/meta-data",
    "http://100.64.0.1/", "http://198.18.0.1/", "http://224.0.0.1/", "http://[::1]/", "http://[::]/", "http://[fe80::1]/", "http://[fc00::1]/", "http://[fd12:3456::1]/",
    "http://[::ffff:127.0.0.1]/", "http://[::ffff:10.0.0.1]/", "http://intranet/", "http://nas.local/", "http://printer.lan/", "http://svc.internal/", "http://foo.localhost/", "http://router.home.arpa/",
  ];
  it.each(blocked)("rejects %s", (url) => {
    expect(checkUrlRestrictions(url, {})).toMatchObject({ allowed: false });
  });
  it("does not rescue an internal host by listing it in urlAllow", () => {
    expect(checkUrlRestrictions("http://169.254.169.254/", { urlAllow: ["169.254.169.254"] })).toMatchObject({ allowed: false });
  });
  it("allows public addresses and names", () => {
    for (const url of ["https://8.8.8.8/", "https://example.com/", "https://[2606:4700:4700::1111]/", "https://172.32.0.1/", "https://100.128.0.1/"]) {
      expect(checkUrlRestrictions(url, {})).toEqual({ allowed: true });
    }
  });
  it("an explicit allowInternal opt-in permits internal hosts (still subject to deny/allow lists)", () => {
    expect(checkUrlRestrictions("http://localhost:3000/", { allowInternal: true })).toEqual({ allowed: true });
    expect(checkUrlRestrictions("http://10.0.0.5/", { allowInternal: true, urlAllow: ["10.0.0.5"] })).toEqual({ allowed: true });
    expect(checkUrlRestrictions("http://10.0.0.6/", { allowInternal: true, urlAllow: ["10.0.0.5"] })).toMatchObject({ allowed: false });
    expect(checkUrlRestrictions("http://localhost/", { allowInternal: true, urlDeny: ["localhost"] })).toMatchObject({ allowed: false });
  });
});

describe("globs are normalized like hosts; degenerate globs match nothing", () => {
  it("matches IDN hosts against unicode or punycode globs", () => {
    expect(checkUrlRestrictions("https://bücher.example/", { urlAllow: ["bücher.example"] })).toEqual({ allowed: true });
    expect(checkUrlRestrictions("https://xn--bcher-kva.example/", { urlAllow: ["bücher.example"] })).toEqual({ allowed: true });
    expect(checkUrlRestrictions("https://shop.bücher.example/", { urlAllow: ["*.bücher.example"] })).toEqual({ allowed: true });
    expect(checkUrlRestrictions("https://bücher.example/", { urlDeny: ["xn--bcher-kva.example"] })).toMatchObject({ allowed: false });
  });
  it("a trailing-dot glob equals the bare one", () => {
    expect(hostMatchesGlob("example.com", "example.com.")).toBe(true);
  });
  it("`*.` and other degenerate globs never match (they do not become `*`)", () => {
    for (const glob of ["*.", "*..", "", ".", "*.*", "a*b.com", "*example.com", "ex ample.com"]) expect(hostMatchesGlob("example.com", glob)).toBe(false);
    expect(checkUrlRestrictions("https://example.com/", { urlAllow: ["*."] })).toMatchObject({ allowed: false });
  });
  it("validateHostGlob accepts valid globs and rejects degenerate ones (used when a grant is saved)", () => {
    for (const g of ["example.com", "*.example.com", "*", "bücher.example", "[::1]"]) expect(validateHostGlob(g)).toBe(true);
    for (const g of ["*.", "", ".", "*.*", "a*b.com", "ex ample.com", "http://example.com"]) expect(validateHostGlob(g)).toBe(false);
  });
});
