import type { Redactor } from "@nexus/redaction";
import { trace, type Attributes, type HrTime } from "@opentelemetry/api";
import { BasicTracerProvider, BatchSpanProcessor, type ReadableSpan, type SpanExporter } from "@opentelemetry/sdk-trace-base";

/**
 * Optional OTLP/HTTP trace export (ADR-0004, research R14). OFF unless an endpoint is configured; the NEXUS event store
 * stays the authoritative history, this is a copy for an operator's own backend (Langfuse, Jaeger, Tempo, ...).
 *
 * Nothing leaves the machine unredacted (SC-011): every string value, name and status message passes through the
 * redactor, and attributes whose KEY looks like a credential are dropped outright. Spans carry identifiers, timings and
 * outcomes only — never tool inputs/outputs, prompts or model responses.
 */
export interface OtlpConfig {
  /** Full traces URL (`http://host:4318/v1/traces`), or a base URL to which `/v1/traces` is appended. */
  readonly endpoint: string;
  /** Extra request headers, e.g. `Authorization` for Langfuse. Never logged. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly serviceName: string;
  readonly redactor: Redactor;
  /** Test seam; defaults to the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Batch delay in ms (default 5000). */
  readonly scheduledDelayMillis?: number;
  readonly timeoutMs?: number;
}

export class OtlpConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OtlpConfigError";
  }
}

const SECRET_KEY = /(authorization|api[-_]?key|secret|token|password|passphrase|credential|cookie|bearer)/i;

/** Parses `k=v,k2=v2` (the OTEL_EXPORTER_OTLP_HEADERS shape). Invalid pairs are rejected loudly. */
export function parseOtlpHeaders(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw?.trim()) return out;
  for (const pair of raw.split(",")) {
    const i = pair.indexOf("=");
    const name = pair.slice(0, i).trim();
    if (i <= 0 || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new OtlpConfigError("NEXUS_OTLP_HEADERS must look like `name=value,name2=value2`");
    out[name] = pair.slice(i + 1).trim();
  }
  return out;
}

/** Accepts only http(s) URLs; a bare base URL gets the standard `/v1/traces` path. */
export function resolveOtlpEndpoint(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OtlpConfigError("NEXUS_OTLP_ENDPOINT must be an http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new OtlpConfigError("NEXUS_OTLP_ENDPOINT must be an http(s) URL");
  if (url.username || url.password) throw new OtlpConfigError("put credentials in NEXUS_OTLP_HEADERS, not in the URL");
  if (!url.pathname.endsWith("/v1/traces")) url.pathname = `${url.pathname.replace(/\/+$/, "")}/v1/traces`;
  return url.toString();
}

const nanos = (t: HrTime): string => (BigInt(t[0]) * 1_000_000_000n + BigInt(t[1])).toString();

type OtlpValue = { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean } | { arrayValue: { values: OtlpValue[] } };

type Scalar = string | number | boolean;
type AttrValue = Scalar | ReadonlyArray<Scalar | null | undefined>;

function toValue(v: AttrValue, redactor: Redactor): OtlpValue {
  if (Array.isArray(v)) return { arrayValue: { values: v.filter((x): x is Scalar => x !== null && x !== undefined).map((x) => toValue(x, redactor)) } };
  if (typeof v === "string") return { stringValue: redactor.redact(v) };
  if (typeof v === "boolean") return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v as number };
}

function toAttributes(attrs: Attributes, redactor: Redactor): Array<{ key: string; value: OtlpValue }> {
  const out: Array<{ key: string; value: OtlpValue }> = [];
  for (const [key, value] of Object.entries(attrs) as Array<[string, AttrValue | undefined]>) {
    if (value === undefined || SECRET_KEY.test(key)) continue;
    out.push({ key, value: toValue(value, redactor) });
  }
  return out;
}

/** OTLP/HTTP JSON body for a batch of finished spans (`ExportTraceServiceRequest`). Exported for tests. */
export function encodeSpans(spans: readonly ReadableSpan[], serviceName: string, redactor: Redactor): unknown {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
        scopeSpans: [
          {
            scope: { name: "nexus" },
            spans: spans.map((s) => {
              const ctx = s.spanContext();
              return {
                traceId: ctx.traceId,
                spanId: ctx.spanId,
                ...(s.parentSpanContext?.spanId ? { parentSpanId: s.parentSpanContext.spanId } : {}),
                name: redactor.redact(s.name),
                kind: 1 + (s.kind as number),
                startTimeUnixNano: nanos(s.startTime),
                endTimeUnixNano: nanos(s.endTime),
                attributes: toAttributes(s.attributes, redactor),
                status: { code: s.status.code, ...(s.status.message ? { message: redactor.redact(s.status.message) } : {}) },
              };
            }),
          },
        ],
      },
    ],
  };
}

export class OtlpHttpSpanExporter implements SpanExporter {
  private readonly url: string;
  private readonly doFetch: typeof fetch;

  constructor(private readonly cfg: OtlpConfig) {
    this.url = resolveOtlpEndpoint(cfg.endpoint);
    this.doFetch = cfg.fetch ?? fetch;
  }

  export(spans: ReadableSpan[], done: (result: { code: number; error?: Error }) => void): void {
    if (spans.length === 0) {
      done({ code: 0 });
      return;
    }
    this.doFetch(this.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...this.cfg.headers },
      body: JSON.stringify(encodeSpans(spans, this.cfg.serviceName, this.cfg.redactor)),
      redirect: "error", // a collector that redirects would receive the credentials elsewhere
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 10_000),
    })
      .then((res) => {
        done(res.ok ? { code: 0 } : { code: 1, error: new Error(`OTLP collector answered ${String(res.status)}`) });
      })
      .catch((e: unknown) => {
        // never include the error text of the request: it can echo headers
        done({ code: 1, error: new Error(e instanceof Error ? e.name : "OTLP export failed") });
      });
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export interface OtlpHandle {
  /** Flushes buffered spans and stops exporting. */
  shutdown(): Promise<void>;
}

/** Registers a global tracer provider that exports to the configured collector. Call after `initTelemetry()`. */
export function initOtlpTracing(cfg: OtlpConfig): OtlpHandle {
  const exporter = new OtlpHttpSpanExporter(cfg);
  const provider = new BasicTracerProvider({
    spanProcessors: [new BatchSpanProcessor(exporter, { scheduledDelayMillis: cfg.scheduledDelayMillis ?? 5000, exportTimeoutMillis: cfg.timeoutMs ?? 10_000 })],
  });
  trace.setGlobalTracerProvider(provider);
  return {
    shutdown: async () => {
      // a collector that is down at exit must not turn a clean shutdown into an error
      await provider.shutdown().catch(() => undefined);
    },
  };
}
