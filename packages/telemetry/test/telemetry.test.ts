import { Writable } from "node:stream";
import { Redactor } from "@nexus/redaction";
import { trace } from "@opentelemetry/api";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import { createLogger, currentTraceId, initTelemetry, withSpan } from "../src/index.js";

const CANARY = "canary-log-secret-123456789";

function capture(): { lines: string[]; stream: Writable } {
  const lines: string[] = [];
  return { lines, stream: new Writable({ write(chunk: Buffer, _e, cb) { lines.push(chunk.toString()); cb(); } }) };
}

describe("logger redaction", () => {
  it("redacts registered secrets in objects, nested values and messages", () => {
    const redactor = new Redactor();
    redactor.register(CANARY);
    const sink = capture();
    const logger = createLogger({ service: "t", redactor, level: "info", destination: sink.stream });
    logger.info({ token: CANARY, nested: { v: `x ${CANARY}` } }, `hello ${CANARY}`);
    const out = sink.lines.join("");
    expect(out).toContain("hello");
    expect(out).not.toContain(CANARY);
  });

  it("redacts credential patterns that were never registered", () => {
    const sink = capture();
    const logger = createLogger({ service: "t", redactor: new Redactor(), level: "info", destination: sink.stream });
    logger.info({ header: "Authorization: Bearer abcdef0123456789xyz" }, "req");
    expect(sink.lines.join("")).not.toContain("abcdef0123456789xyz");
  });

  it("includes the service name", () => {
    const sink = capture();
    createLogger({ service: "control-plane", redactor: new Redactor(), destination: sink.stream }).info("x");
    expect(sink.lines.join("")).toContain('"service":"control-plane"');
  });
});

describe("trace ids", () => {
  it("exposes the active trace id inside a span and none outside", async () => {
    initTelemetry();
    trace.setGlobalTracerProvider(new BasicTracerProvider());
    expect(currentTraceId()).toBeUndefined();
    const id = await withSpan("test", () => Promise.resolve(currentTraceId()));
    expect(id).toMatch(/^[0-9a-f]{32}$/);
  });

  it("adds the trace id to log lines emitted inside a span", async () => {
    initTelemetry();
    trace.setGlobalTracerProvider(new BasicTracerProvider());
    const sink = capture();
    const logger = createLogger({ service: "t", redactor: new Redactor(), destination: sink.stream });
    await withSpan("s", () => { logger.info({ a: 1 }, "in span"); return Promise.resolve(); });
    expect(sink.lines.join("")).toMatch(/"traceId":"[0-9a-f]{32}"/);
  });
});
