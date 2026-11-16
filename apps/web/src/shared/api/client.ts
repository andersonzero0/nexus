import { CSRF_HEADER, ProblemSchema, type ErrorCode, type Problem, type ValidationIssue } from "@nexus/contracts";
import type { z } from "zod";

/** A non-2xx API response, normalised from RFC 9457 problem+json. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "NETWORK_ERROR" | "INVALID_RESPONSE";
  readonly issues: ValidationIssue[];
  readonly context: Record<string, unknown> | undefined;

  constructor(init: { status: number; code: ApiError["code"]; message: string; issues?: ValidationIssue[]; context?: Record<string, unknown> | undefined }) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.issues = init.issues ?? [];
    this.context = init.context;
  }

  get isUnauthenticated(): boolean {
    return this.code === "UNAUTHENTICATED";
  }
}

export interface RequestOptions<S extends z.ZodType | undefined> {
  readonly body?: unknown;
  readonly query?: Record<string, string | number | boolean | undefined>;
  /** Zod schema from `@nexus/contracts`; responses that do not match fail loudly. */
  readonly schema?: S;
  readonly signal?: AbortSignal;
}

type Out<S extends z.ZodType | undefined> = S extends z.ZodType ? z.output<S> : undefined;

export interface ApiClientOptions {
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  /** Called on any 401 (e.g. to bounce to the login page). */
  readonly onUnauthenticated?: () => void;
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly onUnauthenticated: (() => void) | undefined;

  constructor(opts: ApiClientOptions = {}) {
    this.baseUrl = opts.baseUrl ?? "/api";
    this.fetchImpl = opts.fetch ?? ((...args) => fetch(...args));
    this.onUnauthenticated = opts.onUnauthenticated;
  }

  async request<S extends z.ZodType | undefined = undefined>(method: string, path: string, opts: RequestOptions<S> = {}): Promise<Out<S>> {
    const url = new URL(`${this.baseUrl}${path}`, typeof location === "undefined" ? "http://localhost" : location.origin);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: "application/json, application/problem+json" };
    if (method !== "GET" && method !== "HEAD") headers[CSRF_HEADER] = "1";
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url, { method, headers, credentials: "same-origin", ...(body !== undefined ? { body } : {}), ...(opts.signal ? { signal: opts.signal } : {}) });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      throw new ApiError({ status: 0, code: "NETWORK_ERROR", message: "Could not reach the NEXUS server" });
    }

    if (!res.ok) throw await this.toError(res);
    if (res.status === 204 || !opts.schema) return undefined as Out<S>;
    const json: unknown = await res.json().catch(() => undefined);
    const parsed = opts.schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError({ status: res.status, code: "INVALID_RESPONSE", message: `Unexpected response shape from ${method} ${path}` });
    }
    return parsed.data as Out<S>;
  }

  get<S extends z.ZodType | undefined = undefined>(path: string, opts?: RequestOptions<S>) {
    return this.request<S>("GET", path, opts);
  }
  post<S extends z.ZodType | undefined = undefined>(path: string, body?: unknown, opts?: Omit<RequestOptions<S>, "body">) {
    return this.request<S>("POST", path, { ...opts, body });
  }
  patch<S extends z.ZodType | undefined = undefined>(path: string, body?: unknown, opts?: Omit<RequestOptions<S>, "body">) {
    return this.request<S>("PATCH", path, { ...opts, body });
  }
  delete<S extends z.ZodType | undefined = undefined>(path: string, opts?: RequestOptions<S>) {
    return this.request<S>("DELETE", path, opts);
  }

  private async toError(res: Response): Promise<ApiError> {
    const raw: unknown = await res.json().catch(() => undefined);
    const problem = ProblemSchema.safeParse(raw);
    if (problem.success) {
      const p: Problem = problem.data;
      if (p.status === 401) this.onUnauthenticated?.();
      return new ApiError({ status: p.status, code: p.code, message: p.detail, issues: p.issues ?? [], context: p.context });
    }
    if (res.status === 401) this.onUnauthenticated?.();
    return new ApiError({ status: res.status, code: res.status >= 500 ? "INTERNAL_ERROR" : "VALIDATION_FAILED", message: `Request failed (${String(res.status)})` });
  }
}
