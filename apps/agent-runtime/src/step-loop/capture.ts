import { Redactor } from "@nexus/redaction";
import type { EngineResult } from "../engine/port.js";

/** Captures are untrusted provider data: redact recursively before crossing the runtime boundary. */
export function redactCapture(result: EngineResult, apiKey: string | undefined): { request: unknown; response: unknown } | undefined {
  if (!result.capture) return undefined;
  const redactor = new Redactor();
  if (apiKey) redactor.register(apiKey);
  return redactor.redactDeep(result.capture) as { request: unknown; response: unknown };
}
