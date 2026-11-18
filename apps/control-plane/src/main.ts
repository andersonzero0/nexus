import { Redactor } from "@nexus/redaction";
import { initOtlpTracing, initTelemetry } from "@nexus/telemetry";
import { createApp } from "./bootstrap.js";
import { loadConfig } from "./infra/config/config.js";
import { REDACTOR } from "./infra/redaction/redaction.module.js";

// The control plane binds to loopback only (constitution Principle I; research R1).
async function main(): Promise<void> {
  const config = loadConfig();
  initTelemetry(); // trace ids follow awaits, so execution events written inside a span carry its trace_id
  const app = await createApp(config);
  // Optional OTLP export (ADR-0004): off unless NEXUS_OTLP_ENDPOINT is set; everything exported passes the live redactor.
  const otlp = config.otlp ? initOtlpTracing({ ...config.otlp, serviceName: "nexus-control-plane", redactor: app.get<Redactor>(REDACTOR) }) : undefined;
  if (otlp) {
    console.warn("nexus: exporting traces over OTLP (NEXUS_OTLP_ENDPOINT is set)");
    process.once("SIGTERM", () => void otlp.shutdown());
    process.once("SIGINT", () => void otlp.shutdown());
  }
  await app.listen(config.port, config.host);
  console.warn(`nexus control-plane listening on http://${config.host}:${String(config.port)}`);
}

main().catch((err: unknown) => {
  console.error("nexus control-plane failed to start:", err instanceof Error ? err.message : err);
  process.exit(1);
});
