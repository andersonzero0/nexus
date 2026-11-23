import {
  ClaimBundleSchema,
  ClaimRequestSchema,
  FinishRequestSchema,
  HeartbeatRequestSchema,
  InboxRequestSchema,
  PromptTestClaimRequestSchema,
  ReminderRequestSchema,
  ReminderResponseSchema,
  type ReminderRequest,
  type ReminderResponse,
  PromptTestBundleSchema,
  type InboxRequest,
  type InboxResponse,
  RetryReportSchema,
  RuntimeEventsRequestSchema,
  StepCompletionSchema,
  StepStartRequestSchema,
  ToolCallRequestSchema,
  TranscriptAppendSchema,
  type InternalRoute,
} from "@nexus/contracts";
import { z } from "zod";
import { validationFailed } from "../../common/errors.js";
import type { ExecutionRow } from "../executions/execution-mapper.js";
import type { LifecycleService } from "../executions/lifecycle.service.js";
import type { GatewayService } from "../gateway/gateway.service.js";

export interface RouteContext {
  readonly params: Readonly<Record<string, string>>;
  readonly body: unknown;
  /** Authenticated execution (execution-token routes only). */
  readonly execution: ExecutionRow | null;
}

export interface RouteResult {
  readonly status: number;
  readonly body?: unknown;
}

export interface InternalRouteDef {
  /** `METHOD /path` exactly as listed in `INTERNAL_ROUTE_ALLOWLIST`. */
  readonly id: InternalRoute;
  readonly method: "GET" | "POST";
  readonly path: string;
  /** `service` = runtime service token (claim only); `execution` = the per-execution token. */
  readonly auth: "service" | "execution" | "prompt_test";
  readonly handle: (ctx: RouteContext) => Promise<RouteResult>;
}

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const r = schema.safeParse(value);
  if (r.success) return r.data;
  throw validationFailed(r.error.issues.map((i) => ({ path: i.path.filter((p): p is string | number => typeof p !== "symbol"), message: i.message, code: i.code })));
}

const must = <T>(v: T | null | undefined): T => {
  if (v === null || v === undefined) throw new Error("route invariant: missing execution");
  return v;
};

/**
 * The complete internal API surface (runtime-gateway §3). There is deliberately NO route that reads or writes grants,
 * approval policies, agent configuration, credentials, environments or resources (FR-037); `tests/security` asserts
 * this table equals `INTERNAL_ROUTE_ALLOWLIST`.
 */
/** What the conversations module offers the runtime (spec 003): the only conversation-aware internal operation. */
export interface InboxPort {
  deliver(execution: ExecutionRow, req: InboxRequest): Promise<InboxResponse>;
}

/** What the executions module offers the runtime for the platform reminder (spec 004): one note in the caller's own transcript. */
export interface ReminderPort {
  remind(executionId: string, req: ReminderRequest): Promise<ReminderResponse>;
}

/** What the prompt module offers the runtime (spec 004): a one-step request for a Test and its result. Reads or changes no authority. */
export interface PromptTestPort {
  claim(testId: string, runnerId: string): Promise<z.output<typeof PromptTestBundleSchema>>;
  submitResult(testId: string, body: unknown): Promise<void>;
}

export function buildInternalRoutes(lifecycle: LifecycleService, gateway: GatewayService, inbox: InboxPort, promptTests: PromptTestPort, reminders: ReminderPort): InternalRouteDef[] {
  const id = (ctx: RouteContext): string => ctx.params["id"] ?? "";
  return [
    {
      id: "POST /executions/:id/claim",
      method: "POST",
      path: "/executions/:id/claim",
      auth: "service",
      handle: async (ctx) => {
        const bundle = await lifecycle.claim(id(ctx), parse(ClaimRequestSchema, ctx.body));
        return { status: 200, body: ClaimBundleSchema.parse(bundle) };
      },
    },
    {
      id: "POST /executions/:id/heartbeat",
      method: "POST",
      path: "/executions/:id/heartbeat",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await lifecycle.heartbeat(must(ctx.execution), parse(HeartbeatRequestSchema, ctx.body).runnerId) }),
    },
    {
      id: "POST /executions/:id/steps",
      method: "POST",
      path: "/executions/:id/steps",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await lifecycle.startStep(id(ctx), undefined, parse(StepStartRequestSchema, ctx.body)) }),
    },
    {
      id: "POST /executions/:id/steps/:stepId/retry",
      method: "POST",
      path: "/executions/:id/steps/:stepId/retry",
      auth: "execution",
      handle: async (ctx) => {
        await lifecycle.reportRetry(id(ctx), ctx.params["stepId"] ?? "", parse(RetryReportSchema, ctx.body));
        return { status: 204 };
      },
    },
    {
      id: "POST /executions/:id/steps/:stepId/complete",
      method: "POST",
      path: "/executions/:id/steps/:stepId/complete",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await lifecycle.completeStep(id(ctx), ctx.params["stepId"] ?? "", parse(StepCompletionSchema, ctx.body)) }),
    },
    {
      id: "POST /executions/:id/transcript",
      method: "POST",
      path: "/executions/:id/transcript",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await lifecycle.appendTranscript(id(ctx), parse(TranscriptAppendSchema, ctx.body)) }),
    },
    {
      id: "POST /executions/:id/events",
      method: "POST",
      path: "/executions/:id/events",
      auth: "execution",
      handle: async (ctx) => {
        await lifecycle.runtimeEvents(id(ctx), undefined, parse(RuntimeEventsRequestSchema, ctx.body).events);
        return { status: 204 };
      },
    },
    {
      id: "POST /executions/:id/tool-calls",
      method: "POST",
      path: "/executions/:id/tool-calls",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await gateway.callTool(must(ctx.execution), parse(ToolCallRequestSchema, ctx.body)) }),
    },
    {
      id: "GET /executions/:id/tool-calls/:idempotencyKey",
      method: "GET",
      path: "/executions/:id/tool-calls/:idempotencyKey",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await gateway.poll(id(ctx), decodeURIComponent(ctx.params["idempotencyKey"] ?? "")) }),
    },
    {
      // Spec 003: delivers the pending owner messages of the caller's OWN reply turn into its transcript. It reads or changes no
      // authority: only owner text moves into the transcript the runtime already holds.
      id: "POST /executions/:id/inbox",
      method: "POST",
      path: "/executions/:id/inbox",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: await inbox.deliver(must(ctx.execution), parse(InboxRequestSchema, ctx.body)) }),
    },
    {
      // Spec 004 (FR-048): the platform's one reminder per run. It appends a platform-owned note to the caller's OWN transcript.
      id: "POST /executions/:id/reminder",
      method: "POST",
      path: "/executions/:id/reminder",
      auth: "execution",
      handle: async (ctx) => ({ status: 200, body: ReminderResponseSchema.parse(await reminders.remind(id(ctx), parse(ReminderRequestSchema, ctx.body))) }),
    },
    {
      // Spec 004: claims one queued prompt Test (service token); the bundle is the request a run would send, with no tool authority.
      id: "POST /prompt-tests/:id/claim",
      method: "POST",
      path: "/prompt-tests/:id/claim",
      auth: "service",
      handle: async (ctx) => ({ status: 200, body: PromptTestBundleSchema.parse(await promptTests.claim(id(ctx), parse(PromptTestClaimRequestSchema, ctx.body).runnerId)) }),
    },
    {
      // Spec 004: the result of a Test (per-test token). It is labelled read-only; nothing is requested, run or recorded.
      id: "POST /prompt-tests/:id/result",
      method: "POST",
      path: "/prompt-tests/:id/result",
      auth: "prompt_test",
      handle: async (ctx) => {
        await promptTests.submitResult(id(ctx), ctx.body);
        return { status: 204 };
      },
    },
    {
      id: "POST /executions/:id/finish",
      method: "POST",
      path: "/executions/:id/finish",
      auth: "execution",
      handle: async (ctx) => {
        await lifecycle.finish(id(ctx), undefined, parse(FinishRequestSchema, ctx.body));
        return { status: 204 };
      },
    },
  ];
}
