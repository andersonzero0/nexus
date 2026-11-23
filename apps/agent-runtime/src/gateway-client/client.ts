import { request as httpRequest } from "node:http";
import {
  ClaimBundleSchema,
  HeartbeatResponseSchema,
  INTERNAL_API_BASE,
  InboxResponseSchema,
  PromptTestBundleSchema,
  ReminderResponseSchema,
  type ReminderResponse,
  type InboxResponse,
  type PromptTestBundle,
  type PromptTestResultRequest,
  StepCompletionResponseSchema,
  StepStartResponseSchema,
  ToolCallResponseSchema,
  TranscriptAppendResponseSchema,
  type ClaimBundle,
  type FinishRequest,
  type HeartbeatResponse,
  type RetryReport,
  type RuntimeEvent,
  type StepCompletion,
  type StepCompletionResponse,
  type ToolCallRequest,
  type ToolCallResponse,
  type TranscriptEntry,
} from "@nexus/contracts";
import type { z } from "zod";

/** Failure answered by the internal API (`application/problem+json`), or a transport failure (status 0). */
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

interface CallOptions {
  readonly token: string;
  readonly signal?: AbortSignal;
}

/** Contracts-validated HTTP-over-Unix-socket client for `/internal/v1` (T103). Never logs bodies, keys or outputs. */
export class GatewayClient {
  constructor(private readonly socketPath: string) {}

  private call<S extends z.ZodType>(method: "GET" | "POST", path: string, body: unknown, opts: CallOptions, schema?: S): Promise<z.output<S> | undefined> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = httpRequest(
        {
          socketPath: this.socketPath,
          path: `${INTERNAL_API_BASE}${path}`,
          method,
          headers: {
            authorization: `Bearer ${opts.token}`,
            ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}),
          },
          ...(opts.signal ? { signal: opts.signal } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: unknown;
            try {
              json = text ? JSON.parse(text) : undefined;
            } catch {
              reject(new GatewayError(res.statusCode ?? 0, "BAD_RESPONSE", "The control plane sent a non-JSON response"));
              return;
            }
            const status = res.statusCode ?? 0;
            if (status >= 400) {
              const p = (json ?? {}) as { code?: unknown; detail?: unknown };
              reject(new GatewayError(status, typeof p.code === "string" ? p.code : "HTTP_ERROR", typeof p.detail === "string" ? p.detail : `HTTP ${String(status)}`));
              return;
            }
            if (!schema) {
              resolve(undefined);
              return;
            }
            const parsed = schema.safeParse(json);
            if (!parsed.success) {
              reject(new GatewayError(status, "BAD_RESPONSE", "The control plane response did not match the contract"));
              return;
            }
            resolve(parsed.data);
          });
        },
      );
      req.on("error", (e: Error) => {
        reject(e.name === "AbortError" ? e : new GatewayError(0, "TRANSPORT", `Cannot reach the control plane: ${e.message}`));
      });
      if (payload) req.write(payload);
      req.end();
    });
  }

  /** `claim` is the only call authenticated with the runtime service token. */
  async claim(executionId: string, runnerId: string, jobKind: "start" | "continue", serviceToken: string): Promise<ClaimBundle> {
    const out = await this.call("POST", `/executions/${executionId}/claim`, { runnerId, jobKind }, { token: serviceToken }, ClaimBundleSchema);
    if (!out) throw new GatewayError(0, "BAD_RESPONSE", "empty claim response");
    return out;
  }

  /** Spec 004: claims one queued prompt Test (service token). The bundle holds the exact one-step request; it carries no tool authority. */
  async claimPromptTest(testId: string, runnerId: string, serviceToken: string): Promise<PromptTestBundle> {
    const out = await this.call("POST", `/prompt-tests/${testId}/claim`, { runnerId }, { token: serviceToken }, PromptTestBundleSchema);
    if (!out) throw new GatewayError(0, "BAD_RESPONSE", "empty prompt test claim");
    return out;
  }

  /** Spec 004: posts the single model step's outcome with the per-test token. The only call a prompt Test makes after the claim. */
  async postPromptTestResult(testId: string, testToken: string, body: PromptTestResultRequest): Promise<void> {
    await this.call("POST", `/prompt-tests/${testId}/result`, body, { token: testToken });
  }

  /** Binds the per-execution token so callers cannot mix executions up. */
  forExecution(executionId: string, executionToken: string, runnerId: string): ExecutionGateway {
    return new ExecutionGateway(this, executionId, executionToken, runnerId);
  }

  /** @internal used by ExecutionGateway */
  exec<S extends z.ZodType>(method: "GET" | "POST", path: string, body: unknown, opts: CallOptions, schema?: S): Promise<z.output<S> | undefined> {
    return this.call(method, path, body, opts, schema);
  }
}

export class ExecutionGateway {
  constructor(
    private readonly client: GatewayClient,
    readonly executionId: string,
    private readonly token: string,
    private readonly runnerId: string,
  ) {}

  private p(suffix: string): string {
    return `/executions/${this.executionId}${suffix}`;
  }

  async heartbeat(signal?: AbortSignal): Promise<HeartbeatResponse> {
    const r = await this.client.exec("POST", this.p("/heartbeat"), { runnerId: this.runnerId }, { token: this.token, ...(signal ? { signal } : {}) }, HeartbeatResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty heartbeat");
    return r;
  }

  async startStep(index: number, modelId: string): Promise<string> {
    const r = await this.client.exec("POST", this.p("/steps"), { index, modelId }, { token: this.token }, StepStartResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty step response");
    return r.stepId;
  }

  async reportRetry(stepId: string, report: RetryReport): Promise<void> {
    await this.client.exec("POST", this.p(`/steps/${stepId}/retry`), report, { token: this.token });
  }

  async completeStep(stepId: string, completion: StepCompletion): Promise<StepCompletionResponse> {
    const r = await this.client.exec("POST", this.p(`/steps/${stepId}/complete`), completion, { token: this.token }, StepCompletionResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty completion response");
    return r;
  }

  async appendTranscript(expectedVersion: number, entries: TranscriptEntry[]): Promise<number> {
    const r = await this.client.exec("POST", this.p("/transcript"), { expectedVersion, entries }, { token: this.token }, TranscriptAppendResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty transcript response");
    return r.version;
  }

  /** Spec 003: takes the owner messages that arrived while this reply turn worked; they come back as `user` entries (exactly once). */
  async deliverInbox(req: { expectedVersion: number; stepIndex: number }): Promise<InboxResponse> {
    const r = await this.client.exec("POST", this.p("/inbox"), { ...req, runnerId: this.runnerId }, { token: this.token }, InboxResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty inbox response");
    return r;
  }

  async sendEvents(events: RuntimeEvent[]): Promise<void> {
    await this.client.exec("POST", this.p("/events"), { events }, { token: this.token });
  }

  async callTool(req: ToolCallRequest, signal?: AbortSignal): Promise<ToolCallResponse> {
    const r = await this.client.exec("POST", this.p("/tool-calls"), req, { token: this.token, ...(signal ? { signal } : {}) }, ToolCallResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty tool-call response");
    return r;
  }

  async pollToolCall(idempotencyKey: string, signal?: AbortSignal): Promise<ToolCallResponse> {
    const r = await this.client.exec("GET", this.p(`/tool-calls/${encodeURIComponent(idempotencyKey)}`), undefined, { token: this.token, ...(signal ? { signal } : {}) }, ToolCallResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty poll response");
    return r;
  }

  /**
   * Spec 004 (FR-048): asks whether the platform adds its one reminder before the run ends. `sent: true` carries the entry to append to the
   * local transcript and the new version; `sent: false` means finish as usual.
   */
  async requestReminder(req: { expectedVersion: number; stepIndex: number }, signal?: AbortSignal): Promise<ReminderResponse> {
    const r = await this.client.exec("POST", this.p("/reminder"), { ...req, runnerId: this.runnerId }, { token: this.token, ...(signal ? { signal } : {}) }, ReminderResponseSchema);
    if (!r) throw new GatewayError(0, "BAD_RESPONSE", "empty reminder response");
    return r;
  }

  async finish(req: FinishRequest): Promise<void> {
    await this.client.exec("POST", this.p("/finish"), req, { token: this.token });
  }
}
