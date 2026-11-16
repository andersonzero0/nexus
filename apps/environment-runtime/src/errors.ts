/** Typed failure rendered as `{ error: { code, message, ...details } }` with `status`. */
export class RuntimeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RuntimeError";
  }
}
