import { describe, expect, it } from "vitest";
import { Redactor, REDACTED } from "../src/index.js";

const CANARY = "canary-secret-9f3a7c1e-DO-NOT-LEAK";

describe("Redactor — secret registry", () => {
  it("replaces a registered secret everywhere in a string", () => {
    const r = new Redactor();
    r.register(CANARY);
    const out = r.redact(`key=${CANARY} and again ${CANARY}`);
    expect(out).not.toContain(CANARY);
    expect(out).toBe(`key=${REDACTED} and again ${REDACTED}`);
  });

  it("stops redacting after unregister", () => {
    const r = new Redactor();
    const handle = r.register(CANARY);
    r.unregister(handle);
    expect(r.redact(CANARY)).toBe(CANARY);
  });

  it("redacts the longest secret first when secrets overlap", () => {
    const r = new Redactor();
    r.register("abcdef-secret");
    r.register("abcdef-secret-long-version");
    expect(r.redact("x abcdef-secret-long-version y")).toBe(`x ${REDACTED} y`);
  });

  it("redacts JSON-escaped and URL-encoded forms of a secret", () => {
    const r = new Redactor();
    const secret = 'pa"ss/word+1234';
    r.register(secret);
    expect(r.redact(JSON.stringify({ v: secret }))).not.toContain('pa\\"ss');
    expect(r.redact(`q=${encodeURIComponent(secret)}`)).not.toContain(encodeURIComponent(secret));
  });

  it("ignores registrations that are too short to be safe", () => {
    const r = new Redactor();
    r.register("ab");
    expect(r.redact("ab cd ab")).toBe("ab cd ab");
  });

  it("escapes regex metacharacters in secrets", () => {
    const r = new Redactor();
    r.register("a.b*c(d)[e]+?^$|{}");
    expect(r.redact("zz a.b*c(d)[e]+?^$|{} zz")).toBe(`zz ${REDACTED} zz`);
    expect(r.redact("zz aXbbbbc zz")).toBe("zz aXbbbbc zz");
  });
});

describe("Redactor — pattern redaction", () => {
  const r = new Redactor();
  it.each([
    ["Authorization: Bearer abc.def-ghi_123456789", "abc.def-ghi_123456789"],
    ["x-api-key: sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv", "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv"],
    ["token sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz012345", "sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz012345"],
    ["ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789", "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789"],
    ['{"apiKey":"super-long-secret-value-123"}', "super-long-secret-value-123"],
    ["password=hunter2hunter2", "hunter2hunter2"],
    ["postgres://nexus:p4ssw0rdXYZ@127.0.0.1:5432/nexus", "p4ssw0rdXYZ"],
  ])("redacts %s", (input, leaked) => {
    const out = r.redact(input);
    expect(out).not.toContain(leaked);
    expect(out).toContain(REDACTED);
  });

  it("leaves ordinary text alone", () => {
    expect(r.redact("What is 17% of 2,340?")).toBe("What is 17% of 2,340?");
  });
});

describe("Redactor — deep traversal", () => {
  it("redacts nested JSON values, keys, and arrays without mutating the input", () => {
    const r = new Redactor();
    r.register(CANARY);
    const input = {
      a: CANARY,
      b: [1, { c: `prefix ${CANARY} suffix` }],
      [`k-${CANARY}`]: true,
      n: null,
      d: 3,
    };
    const snapshot = JSON.stringify(input);
    const out = r.redactDeep(input);
    expect(JSON.stringify(out)).not.toContain(CANARY);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect((out as { d: number }).d).toBe(3);
  });

  it("handles cycles without hanging", () => {
    const r = new Redactor();
    r.register(CANARY);
    const a: Record<string, unknown> = { s: CANARY };
    a["self"] = a;
    const out = r.redactDeep(a) as Record<string, unknown>;
    expect(out["s"]).toBe(REDACTED);
  });

  it("redacts very long text efficiently", () => {
    const r = new Redactor();
    r.register(CANARY);
    const big = `${"lorem ipsum ".repeat(200_000)}${CANARY}${" tail".repeat(1000)}`;
    const t0 = performance.now();
    const out = r.redact(big);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(out).not.toContain(CANARY);
  });

  it("redacts Error messages and stacks", () => {
    const r = new Redactor();
    r.register(CANARY);
    const out = r.redactDeep(new Error(`boom ${CANARY}`)) as { message: string };
    expect(out.message).not.toContain(CANARY);
  });
});
