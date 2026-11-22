import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Inject, Logger } from "@nestjs/common";
import { PROBLEM_CONTENT_TYPE, type ErrorCode, type Problem } from "@nexus/contracts";
import type { Response } from "express";
import { RedactionService } from "../infra/redaction/redaction.module.js";
import { DomainError } from "@nexus/domain";
import { NexusError } from "./errors.js";

const TITLES: Partial<Record<number, string>> = {
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict",
  422: "Unprocessable Entity", 429: "Too Many Requests", 500: "Internal Server Error",
};

/** Converts every thrown error into RFC 9457 `application/problem+json` with a stable `code`. */
@Catch()
export class ProblemJsonFilter implements ExceptionFilter {
  private readonly logger = new Logger("ProblemJson");

  constructor(@Inject(RedactionService) private readonly redaction: RedactionService) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const { problem, headers } = this.toProblem(exception);
    if (problem.status >= 500) {
      const cause = exception instanceof Error && exception.cause instanceof Error ? `\nCaused by: ${exception.cause.message}` : "";
      this.logger.error(this.redaction.redact(`${exception instanceof Error ? (exception.stack ?? exception.message) : String(exception)}${cause}`));
    }
    if (res.headersSent) return;
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.status(problem.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(this.redaction.redactJson(problem)));
  }

  private toProblem(raw: unknown): { problem: Problem; headers: Record<string, string> } {
    const e = raw instanceof DomainError ? new NexusError(raw.code, raw.message, raw.context ? { context: raw.context } : {}) : raw;
    if (e instanceof NexusError) {
      const problem: Problem = {
        type: `urn:nexus:error:${e.code.toLowerCase()}`,
        title: e.options.title ?? TITLES[e.status] ?? e.code,
        status: e.status,
        code: e.code,
        detail: e.message,
        ...(e.options.issues ? { issues: e.options.issues } : {}),
        ...(e.options.context ? { context: e.options.context } : {}),
      };
      return { problem, headers: e.options.headers ?? {} };
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const code: ErrorCode = status === 401 ? "UNAUTHENTICATED" : status === 403 ? "FORBIDDEN_ORIGIN" : status === 404 ? "NOT_FOUND" : status === 429 ? "RATE_LIMITED" : status >= 500 ? "INTERNAL_ERROR" : "VALIDATION_FAILED";
      return {
        problem: { type: `urn:nexus:error:${code.toLowerCase()}`, title: TITLES[status] ?? e.name, status, code, detail: status >= 500 ? "Internal error" : e.message },
        headers: {},
      };
    }
    // Unknown error: never leak internals (secrets could be inside).
    return {
      problem: { type: "urn:nexus:error:internal_error", title: "Internal Server Error", status: 500, code: "INTERNAL_ERROR", detail: "Internal error" },
      headers: {},
    };
  }
}
