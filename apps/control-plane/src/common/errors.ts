import type { ErrorCode, ValidationIssue } from "@nexus/contracts";
import type { DomainError } from "@nexus/domain";

const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  FORBIDDEN_ORIGIN: 403,
  VALIDATION_FAILED: 400,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  CONFIRMATION_REQUIRED: 409,
  INVALID_TRANSITION: 409,
  AGENT_HAS_ACTIVE_EXECUTIONS: 409,
  SETUP_ALREADY_COMPLETE: 409,
  APPROVAL_ALREADY_DECIDED: 409,
  PAUSE_UNSUPPORTED: 409,
  NOT_CLAIMABLE: 409,
  LIMIT_REACHED: 409,
  OUTCOME_UNKNOWN: 409,
  RESOURCE_AMBIGUOUS: 422,
  CAPACITY_INSUFFICIENT: 409,
  RATE_LIMITED: 429,
  AGENT_DISABLED: 422,
  AGENT_MISCONFIGURED: 422,
  PROVIDER_CREDENTIAL_MISSING: 422,
  PROVIDER_CREDENTIAL_INVALID: 422,
  MODEL_UNAVAILABLE: 422,
  PERMISSION_MISSING: 422,
  TEMPLATE_UNAVAILABLE: 424,
  INTEGRATION_UNREACHABLE: 502,
  AGENT_DELETED: 409,
  PENDING_QUEUE_FULL: 409,
  CONTEXT_WINDOW_EXCEEDED: 409,
  PART_OF_CONVERSATION: 409,
  CUSTOM_BASE_EMPTY: 422,
  PROMPT_TOO_LARGE: 409,
  MEMORY_CEILING_REACHED: 409,
  MEMORY_DUPLICATE: 409,
  NOTE_TOO_LONG: 422,
  PROMPT_TEST_LIMIT: 409,
  MEMORY_DISABLED: 409,
  INTERNAL_ERROR: 500,
};

/** A domain error that maps to a stable problem+json `code` (contracts/rest-api.md). */
export class NexusError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    detail: string,
    readonly options: { status?: number; title?: string; issues?: ValidationIssue[]; context?: Record<string, unknown>; headers?: Record<string, string> } = {},
  ) {
    super(detail);
    this.name = "NexusError";
    this.status = options.status ?? STATUS_BY_CODE[code] ?? 400;
  }
}

/** Maps a framework-free DomainError to the HTTP-aware NexusError. */
export const fromDomain = (e: DomainError): NexusError => new NexusError(e.code, e.message, e.context ? { context: e.context } : {});

export const unauthenticated = (detail = "Authentication required"): NexusError => new NexusError("UNAUTHENTICATED", detail);
export const forbiddenOrigin = (detail: string): NexusError => new NexusError("FORBIDDEN_ORIGIN", detail);
export const notFound = (what: string): NexusError => new NexusError("NOT_FOUND", `${what} not found`);
export const validationFailed = (issues: ValidationIssue[], detail = "Request validation failed"): NexusError =>
  new NexusError("VALIDATION_FAILED", detail, { issues });
