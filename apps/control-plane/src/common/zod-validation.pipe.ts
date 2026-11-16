import { type PipeTransform } from "@nestjs/common";
import type { ValidationIssue } from "@nexus/contracts";
import type { z } from "zod";
import { validationFailed } from "./errors.js";

/** Parses a body/query/param with a Zod schema; failure → `400 VALIDATION_FAILED` with field issues. */
export class ZodValidationPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const result = this.schema.safeParse(value);
    if (result.success) return result.data;
    const issues: ValidationIssue[] = result.error.issues.map((i) => ({
      path: i.path.filter((p): p is string | number => typeof p === "string" || typeof p === "number"),
      message: i.message,
      code: i.code,
    }));
    throw validationFailed(issues);
  }
}
