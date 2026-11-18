import { Redactor } from "@nexus/redaction";
import { trace } from "@opentelemetry/api";
import { describe, expect, it } from "vitest";
import { OtlpConfigError, initOtlpTracing, initTelemetry, parseOtlpHeaders, resolveOtlpEndpoint, withSpan } from "../src/index.js";

const SECRET = "canary-otlp-secret-0123456789";

describe("OTLP configuration", () => {
  it("appends /v1/traces to a base URL and keeps a full one", () => {
    expect(resolveOtlpEndpoint("http://127.0.0.1:4318")).toBe("http://127.0.0.1:4318/v1/traces");
    expect(resolveOtlpEndpoint("https://cloud.langfuse.com/api/public/otel/")).toBe("https://cloud.langfuse.com/api/public/otel/v1/traces");
    expect(resolveOtlpEndpoint("http://c:4318/v1/traces")).toBe("http://c:4318/v1/traces");
  });
  it("rejects non-http URLs and credentials in the URL", () => {
    for (const bad of ["ftp://x/", "file:///etc/passwd", "not a url", "http://user:pw@host/"]) expect(() => resolveOtlpEndpoint(bad), bad).toThrow(OtlpConfigError);
  });
  it("parses headers and rejects malformed pairs", () => {
    expect(parseOtlpHeaders("Authorization=Basic abc==, x-a=b")).toEqual({ Authorization: "Basic abc==", "x-a": "b" });
    expect(parseOtlpHeaders(undefined)).toEqual({});
    expect(() => parseOtlpHeaders("novalue")).toThrow(OtlpConfigError);
    expect(() => parseOtlpHeaders("bad name=x")).toThrow(OtlpConfigError);
  });
});

describe("OTLP export", () => {
  it("exports spans with their trace id, redacted, without secret-looking attributes", async () => {
    initTelemetry();
    const redactor = new Redactor();
    redactor.register(SECRET);
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const handle = initOtlpTracing({
      endpoint: "http://collector.invalid:4318",
      headers: { Authorization: "Basic dGVzdA==" },
      serviceName: "nexus-test",
      redactor,
      scheduledDelayMillis: 10,
      fetch: ((url: string, init: RequestInit) => {
        calls.push({ url, init });
        return Promise.resolve(new Response("{}", { status: 200 }));
      }) as typeof fetch,
    });
    let traceId = "";
    await withSpan(`tool.call ${SECRET}`, async (span) => {
      traceId = span.spanContext().traceId;
      span.setAttribute("nexus.execution_id", "e1");
      span.setAttribute("nexus.note", `leak ${SECRET}`);
      span.setAttribute("api_key", SECRET);
      return Promise.resolve();
    }, { "nexus.tool_key": "clock.now" });
    await handle.shutdown();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://collector.invalid:4318/v1/traces");
    expect((calls[0]?.init.headers as Record<string, string>)["Authorization"]).toBe("Basic dGVzdA==");
    expect(calls[0]?.init.redirect).toBe("error");
    const body = typeof calls[0]?.init.body === "string" ? calls[0].init.body : "";
    expect(body).toContain(traceId);
    expect(body).toContain("clock.now");
    expect(body).toContain("nexus-test");
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain("api_key");
    trace.disable();
  });

  it("a failing collector never breaks the caller", async () => {
    initTelemetry();
    const handle = initOtlpTracing({ endpoint: "http://collector.invalid", serviceName: "t", redactor: new Redactor(), scheduledDelayMillis: 10, fetch: () => Promise.reject(new Error(`boom ${SECRET}`)) });
    await expect(withSpan("x", () => Promise.resolve(42))).resolves.toBe(42);
    await handle.shutdown();
    trace.disable();
  });
});
