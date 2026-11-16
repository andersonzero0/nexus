/** Minimal authenticated API client for tests: cookie jar + the mandatory CSRF header. */
export interface ApiResponse<T = unknown> {
  readonly status: number;
  readonly headers: Headers;
  readonly body: T;
  readonly text: string;
}

export class TestApiClient {
  private cookie: string | undefined;

  constructor(
    private readonly baseUrl: string,
    private readonly defaults: { origin?: string; csrf?: boolean } = {},
  ) {}

  get sessionCookie(): string | undefined {
    return this.cookie;
  }

  clearSession(): void {
    this.cookie = undefined;
  }

  async request<T = unknown>(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; csrf?: boolean; origin?: string | null } = {}): Promise<ApiResponse<T>> {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const origin = opts.origin === undefined ? this.defaults.origin : (opts.origin ?? undefined);
    if (origin) headers["origin"] = origin;
    if ((opts.csrf ?? this.defaults.csrf ?? true) && method !== "GET") headers["x-nexus-csrf"] = "1";
    if (this.cookie) headers["cookie"] = this.cookie;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    const res = await fetch(`${this.baseUrl}${path}`, { method, headers, ...(body !== undefined ? { body } : {}), redirect: "manual" });
    const set = res.headers.get("set-cookie");
    if (set) {
      const pair = set.split(";")[0] ?? "";
      this.cookie = pair.endsWith("=") ? undefined : pair;
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : undefined;
    } catch {
      /* non-JSON body */
    }
    return { status: res.status, headers: res.headers, body: parsed as T, text };
  }

  get = <T = unknown>(path: string, opts?: Parameters<TestApiClient["request"]>[2]) => this.request<T>("GET", path, opts);
  post = <T = unknown>(path: string, body?: unknown, opts?: Parameters<TestApiClient["request"]>[2]) => this.request<T>("POST", path, { ...opts, body });
  patch = <T = unknown>(path: string, body?: unknown, opts?: Parameters<TestApiClient["request"]>[2]) => this.request<T>("PATCH", path, { ...opts, body });
  delete = <T = unknown>(path: string, opts?: Parameters<TestApiClient["request"]>[2]) => this.request<T>("DELETE", path, opts);
}
