import type { ErrorCode } from "@nexus/contracts";

/** Framework-free domain failure carrying a stable contract error code; the control plane maps it to problem+json. */
export class DomainError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly context?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DomainError";
  }
}
