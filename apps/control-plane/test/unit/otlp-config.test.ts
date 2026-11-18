import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/infra/config/config.js";

const base = { DATABASE_URL: "postgres://x", REDIS_URL: "redis://x" };

describe("OTLP configuration (ADR-0004)", () => {
  it("is off by default", () => {
    expect(loadConfig({ ...base }).otlp).toBeUndefined();
  });
  it("accepts an http(s) endpoint and headers", () => {
    const c = loadConfig({ ...base, NEXUS_OTLP_ENDPOINT: "http://127.0.0.1:4318", NEXUS_OTLP_HEADERS: "Authorization=Basic abc" });
    expect(c.otlp).toEqual({ endpoint: "http://127.0.0.1:4318/v1/traces", headers: { Authorization: "Basic abc" } });
  });
  it("rejects a bad endpoint or malformed headers at startup", () => {
    expect(() => loadConfig({ ...base, NEXUS_OTLP_ENDPOINT: "ftp://x" })).toThrow(ConfigError);
    expect(() => loadConfig({ ...base, NEXUS_OTLP_ENDPOINT: "http://x:4318", NEXUS_OTLP_HEADERS: "oops" })).toThrow(ConfigError);
  });
});
