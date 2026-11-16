# ADR-0004: Langfuse as an optional OTLP destination; NEXUS event store is authoritative

- **Status**: Accepted (2026-11-16)
- **Source**: research R14; constitution Principles VI, VII

## Decision
The NEXUS event store (Postgres `execution_events`) is the authoritative execution history. All services use
OpenTelemetry JS for traces and metrics, with trace/span ids carried on execution events and internal calls. OTLP
export is **off by default** and configurable; Langfuse is supported as an optional OTLP destination that the user
runs themselves. Logs are structured JSON via pino with redaction.

## Rationale
Self-hosted Langfuse v3 needs web + worker + Postgres + Redis + ClickHouse + S3 storage (about 4 vCPU / 16 GiB),
which competes with the reference machine's headroom (2 desktop environments + 3 executions, SC-012). Model-call
capture, usage and cost are already first-class NEXUS data (FR-053, FR-054).

## Alternatives rejected
Bundling Langfuse in compose (resource cost); no OpenTelemetry (loses cross-service debugging).
