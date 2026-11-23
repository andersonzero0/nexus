import { z } from "zod";

/** Stable machine-readable error codes (contracts/rest-api.md). Non-exhaustive by contract; this is the v1 set. */
export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "FORBIDDEN_ORIGIN",
  "VALIDATION_FAILED",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "CONFIRMATION_REQUIRED",
  "INVALID_TRANSITION",
  "AGENT_DISABLED",
  "AGENT_MISCONFIGURED",
  "PROVIDER_CREDENTIAL_MISSING",
  "PROVIDER_CREDENTIAL_INVALID",
  "MODEL_UNAVAILABLE",
  "PERMISSION_MISSING",
  "AGENT_HAS_ACTIVE_EXECUTIONS",
  "ENVIRONMENT_CAPACITY_INSUFFICIENT",
  "CAPACITY_INSUFFICIENT",
  "TEMPLATE_UNAVAILABLE",
  "RESOURCE_UNAVAILABLE",
  "RESOURCE_AMBIGUOUS",
  "PAUSE_UNSUPPORTED",
  "APPROVAL_ALREADY_DECIDED",
  "HOST_PATH_OUTSIDE_ROOT",
  "HOST_SYMLINK_ESCAPE",
  "HOST_COMMAND_NOT_ALLOWED",
  "HOST_CWD_NOT_ALLOWED",
  "HOST_CAPABILITY_DISABLED",
  "HOST_TIMEOUT",
  "INTEGRATION_UNREACHABLE",
  "MCP_INVALID_OUTPUT",
  "LIMIT_REACHED",
  "OUTCOME_UNKNOWN",
  "NOT_CLAIMABLE",
  "SETUP_ALREADY_COMPLETE",
  "RATE_LIMITED",
  "INTERNAL_ERROR",
  // Spec 003 (agent conversations)
  "AGENT_DELETED",
  "PENDING_QUEUE_FULL",
  "CONTEXT_WINDOW_EXCEEDED",
  "PART_OF_CONVERSATION",
  // Spec 004 (agent prompt, memory, lean context)
  "CUSTOM_BASE_EMPTY",
  "PROMPT_TOO_LARGE",
  "MEMORY_CEILING_REACHED",
  "MEMORY_DUPLICATE",
  "NOTE_TOO_LONG",
  "PROMPT_TEST_LIMIT",
  "MEMORY_DISABLED",
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ValidationIssueSchema = z.object({
  path: z.array(z.union([z.string(), z.number()])),
  message: z.string(),
  code: z.string().optional(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

/** Context of `409 CONFIRMATION_REQUIRED` (FR-026): what is affected and the token to repeat the call with. */
export const ConfirmationContextSchema = z.object({
  affected: z.record(z.string(), z.unknown()),
  confirmToken: z.string().min(1),
});
export type ConfirmationContext = z.infer<typeof ConfirmationContextSchema>;

/** RFC 9457 `application/problem+json` body. */
export const ProblemSchema = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  code: ErrorCodeSchema,
  detail: z.string(),
  issues: z.array(ValidationIssueSchema).optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});
export type Problem = z.infer<typeof ProblemSchema>;

export const ConfirmationRequiredProblemSchema = ProblemSchema.extend({
  status: z.literal(409),
  code: z.literal("CONFIRMATION_REQUIRED"),
  context: ConfirmationContextSchema,
});

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

export const MAX_PAGE_LIMIT = 200;
export const DEFAULT_PAGE_LIMIT = 50;

/** `?limit=50&cursor=<opaque>` */
export const PaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_LIMIT).default(DEFAULT_PAGE_LIMIT),
  cursor: z.string().min(1).optional(),
});
export type PaginationQuery = z.infer<typeof PaginationQuerySchema>;

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item), nextCursor: z.string().nullable() });
export type Page<T> = { items: T[]; nextCursor: string | null };

/** Optimistic concurrency for PATCH of editable entities (409 VERSION_CONFLICT). */
export const IfVersionSchema = z.object({ ifVersion: z.number().int().nonnegative() });

/** `?confirmToken=` for confirmation-flow repeats; valid 2 minutes, bound to the same action and target. */
export const ConfirmTokenQuerySchema = z.object({ confirmToken: z.string().min(1).optional() });
export const CONFIRM_TOKEN_TTL_S = 120;

export const UuidSchema = z.uuid();
export const IsoDateTimeSchema = z.iso.datetime({ offset: true });
