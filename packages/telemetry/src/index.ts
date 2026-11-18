import { Redactor } from "@nexus/redaction";
import { context, trace, SpanStatusCode, type Span } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { pino, type Logger, type LoggerOptions } from "pino";

export { context, trace, SpanStatusCode, type Span };
export { OtlpConfigError, OtlpHttpSpanExporter, encodeSpans, initOtlpTracing, parseOtlpHeaders, resolveOtlpEndpoint, type OtlpConfig, type OtlpHandle } from "./otlp.js";

export interface LoggerConfig {
  readonly service: string;
  readonly level?: string;
  /** Redactor applied to every log line (registered secrets + credential patterns). */
  readonly redactor: Redactor;
  /** Output stream; defaults to stdout. Tests pass a capturing stream. */
  readonly destination?: NodeJS.WritableStream;
}

/** Registers async context propagation so spans and trace ids follow awaits. Call once per process. */
export function initTelemetry(): void {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
}

/** Current trace id, to carry on execution events and internal calls (research R14). */
export function currentTraceId(): string | undefined {
  const id = trace.getSpan(context.active())?.spanContext().traceId;
  return id && id !== "00000000000000000000000000000000" ? id : undefined;
}

/**
 * Structured JSON logger. Redaction runs in two places so a secret cannot slip through either path:
 * the serializer hook for objects (`formatters.log`) and `hooks.logMethod` for the message string.
 */
export function createLogger(cfg: LoggerConfig): Logger {
  const options: LoggerOptions = {
    level: cfg.level ?? "info",
    base: { service: cfg.service },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      log: (obj) => {
        const traceId = currentTraceId();
        const redacted = cfg.redactor.redactDeep(obj) as Record<string, unknown>;
        return traceId ? { ...redacted, traceId } : redacted;
      },
    },
    hooks: {
      logMethod(args, method) {
        const mapped = args.map((a) => (typeof a === "string" ? cfg.redactor.redact(a) : a));
        method.apply(this, mapped as Parameters<typeof method>);
      },
    },
  };
  return cfg.destination ? pino(options, cfg.destination as Parameters<typeof pino>[1]) : pino(options);
}

/** Runs `fn` inside a named span; records failures. Uses the global tracer (no-op until an SDK is registered). */
export async function withSpan<T>(name: string, fn: (span: Span) => Promise<T>, attributes: Record<string, string | number | boolean> = {}): Promise<T> {
  return trace.getTracer("nexus").startActiveSpan(name, { attributes }, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: err instanceof Error ? err.name : "error" });
      throw err;
    } finally {
      span.end();
    }
  });
}
