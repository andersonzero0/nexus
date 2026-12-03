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

// ── Spec 003: conversation helpers ───────────────────────────────────────────────────────────────────────────────────
import type { ApprovalRequest, ConversationDetail, ConversationTurn, CreateConversationResponse, ExecutionDetail, SendMessageResponse, StopConversationResponse, ToolInvocation, TurnsPage } from "@nexus/contracts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function ok<T>(r: ApiResponse<T>, what: string, expected: readonly number[]): T {
  if (!expected.includes(r.status)) throw new Error(`${what} failed: ${String(r.status)} ${r.text}`);
  return r.body;
}

/** `POST /agents/:agentId/conversations` with its first message (auto `clientMessageId`). */
export const createConversation = (c: TestApiClient, agentId: string, text: string, clientMessageId: string = crypto.randomUUID()): Promise<CreateConversationResponse> =>
  c.post<CreateConversationResponse>(`/agents/${agentId}/conversations`, { text, clientMessageId }).then((r) => ok(r, "createConversation", [201]));

/** `POST /conversations/:id/messages` (auto `clientMessageId`). Returns the raw response so tests can assert refusals. */
export const sendMessageRaw = (c: TestApiClient, conversationId: string, text: string, clientMessageId: string = crypto.randomUUID()): Promise<ApiResponse<SendMessageResponse>> =>
  c.post<SendMessageResponse>(`/conversations/${conversationId}/messages`, { text, clientMessageId });
export const sendMessage = (c: TestApiClient, conversationId: string, text: string, clientMessageId?: string): Promise<SendMessageResponse> =>
  sendMessageRaw(c, conversationId, text, clientMessageId).then((r) => ok(r, "sendMessage", [202]));

export const getConversation = (c: TestApiClient, conversationId: string): Promise<ConversationDetail> =>
  c.get<ConversationDetail>(`/conversations/${conversationId}`).then((r) => ok(r, "getConversation", [200]));

export const listTurns = (c: TestApiClient, conversationId: string, query = "limit=50"): Promise<TurnsPage> =>
  c.get<TurnsPage>(`/conversations/${conversationId}/turns?${query}`).then((r) => ok(r, "listTurns", [200]));

export const stopConversation = (c: TestApiClient, conversationId: string): Promise<StopConversationResponse> =>
  c.post<StopConversationResponse>(`/conversations/${conversationId}/stop`).then((r) => ok(r, "stopConversation", [200]));

export const resumeConversation = (c: TestApiClient, conversationId: string): Promise<ApiResponse<{ turn: { id: string; number: number } }>> =>
  c.post<{ turn: { id: string; number: number } }>(`/conversations/${conversationId}/resume`);

const TERMINAL = new Set(["completed", "failed", "cancelled", "interrupted"]);

/** Waits until the given turn (execution) reached a terminal state. */
export async function waitForTurnEnd(c: TestApiClient, turnId: string, timeoutMs = 30_000): Promise<ExecutionDetail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const detail = (await c.get<ExecutionDetail>(`/executions/${turnId}`)).body;
    if (TERMINAL.has(detail.state)) return detail;
    if (Date.now() > deadline) throw new Error(`turn ${turnId} still ${detail.state} after ${String(timeoutMs)} ms`);
    await sleep(50);
  }
}

/** Waits until nothing is active and nothing is pending (the conversation is idle and has caught up). */
export async function waitForIdle(c: TestApiClient, conversationId: string, timeoutMs = 30_000): Promise<ConversationDetail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const d = await getConversation(c, conversationId);
    // the status flips to idle in the transaction after the turn ends: a read between the two shows no active turn and still "replying"
    if (d.activeTurn === null && d.pending.length === 0 && d.status !== "replying") return d;
    if (Date.now() > deadline) throw new Error(`conversation ${conversationId} not idle after ${String(timeoutMs)} ms (${d.status}, ${String(d.pending.length)} pending)`);
    await sleep(50);
  }
}

export interface ScenarioOutcome {
  /** Final state of every execution involved (one for a task, one per turn for a conversation). */
  readonly states: string[];
  readonly executionIds: string[];
  readonly tools: Array<{ toolKey: string; status: string; decision: string | null; errorCode: string | null; reason: string | null }>;
  readonly approvals: Array<{ operation: string; status: string }>;
  /** Audit actions tied to the executions, in order. */
  readonly audit: string[];
}

export interface RunScenarioOptions {
  readonly via: "task" | "conversation";
  readonly agentId: string;
  /** Script name (prefixed as `script:<name>`). */
  readonly script: string;
  readonly text?: string;
  /** Decide pending approvals while waiting: default `leave` (the scenario stops there). */
  readonly approvals?: "approve" | "reject" | "leave";
  /** Direct SQL for audit records (the audit API paginates and filters differently). */
  readonly auditActions?: (executionIds: string[]) => Promise<string[]>;
  readonly timeoutMs?: number;
}

/**
 * Runs the same scripted scenario through a task or through a conversation and returns a comparable outcome, so the security parity
 * suite (SC-005) can assert identical behaviour. The first message is `script:<name> <text>`, exactly like a task.
 */
export async function runScenario(c: TestApiClient, o: RunScenarioOptions): Promise<ScenarioOutcome> {
  const message = `script:${o.script}${o.text ? ` ${o.text}` : ""}`;
  const timeoutMs = o.timeoutMs ?? 30_000;
  const executionIds: string[] = [];
  const decide = async (executionId: string): Promise<void> => {
    if (o.approvals === undefined || o.approvals === "leave") return;
    const pending = (await c.get<ApprovalRequest[]>(`/approvals?status=pending&executionId=${executionId}`)).body;
    for (const a of pending) await c.post(`/approvals/${a.id}/${o.approvals === "approve" ? "approve" : "reject"}`, {});
  };
  const settled = async (executionId: string): Promise<ExecutionDetail> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const d = (await c.get<ExecutionDetail>(`/executions/${executionId}`)).body;
      if (TERMINAL.has(d.state)) return d;
      if (d.state === "waiting_for_approval") {
        if (o.approvals === undefined || o.approvals === "leave") return d;
        await decide(executionId);
      }
      if (Date.now() > deadline) throw new Error(`execution ${executionId} still ${d.state}`);
      await sleep(50);
    }
  };
  if (o.via === "task") {
    const r = await c.post<{ executionId: string }>(`/agents/${o.agentId}/executions`, { task: message });
    const { executionId } = ok(r, "submit task", [202]);
    executionIds.push(executionId);
    await settled(executionId);
  } else {
    const created = await createConversation(c, o.agentId, message);
    executionIds.push(created.turn.id);
    await settled(created.turn.id);
  }
  const states: string[] = [];
  const tools: ScenarioOutcome["tools"] = [];
  const approvals: ScenarioOutcome["approvals"] = [];
  for (const id of executionIds) {
    states.push((await c.get<ExecutionDetail>(`/executions/${id}`)).body.state);
    const invs = (await c.get<ToolInvocation[]>(`/executions/${id}/tool-invocations`)).body;
    for (const i of invs) tools.push({ toolKey: i.toolKey, status: i.status, decision: i.decision, errorCode: i.error?.code ?? null, reason: i.decisionReason });
    for (const a of (await c.get<ApprovalRequest[]>(`/approvals?executionId=${id}`)).body) approvals.push({ operation: a.operation, status: a.status });
  }
  return { states, executionIds, tools, approvals, audit: o.auditActions ? await o.auditActions(executionIds) : [] };
}

export type { ConversationTurn };
