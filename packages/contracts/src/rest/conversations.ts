import { z } from "zod";
import { ErrorCodeSchema, IsoDateTimeSchema, pageOf } from "./common.js";
import { ExecutionUsageSchema } from "./executions.js";
import { ExecutionStateSchema } from "../ws/events.js";

/** Spec 003 limits (contracts/rest-api.md); mirrored by DB checks. */
export const MAX_MESSAGE_CHARS = 20_000;
export const MAX_TITLE_CHARS = 120;
export const MAX_HANDOFF_NOTE_CHARS = 20_000;
export const MAX_PENDING_MESSAGES_CONTRACT = 10;

export const CONVERSATION_STATUSES = ["idle", "replying", "waiting_for_approval", "closed"] as const;
export const ConversationStatusSchema = z.enum(CONVERSATION_STATUSES);
export type ConversationStatus = z.infer<typeof ConversationStatusSchema>;

export const TITLE_SOURCES = ["auto", "owner"] as const;
export const TitleSourceSchema = z.enum(TITLE_SOURCES);

export const CONTEXT_WINDOW_SOURCES = ["provider", "runtime_probe", "assumed_default"] as const;
export const ContextWindowSourceSchema = z.enum(CONTEXT_WINDOW_SOURCES);
export type ContextWindowSource = z.infer<typeof ContextWindowSourceSchema>;

export const TURN_KINDS = ["reply", "handoff"] as const;
export const TurnKindSchema = z.enum(TURN_KINDS);
export type TurnKind = z.infer<typeof TurnKindSchema>;

export const ContextMeterSchema = z.object({
  /** Provider-reported, last reply step (R9). */
  usedTokens: z.number().int().nonnegative(),
  /** null = unknown → tokens only, no suggestion. */
  windowTokens: z.number().int().positive().nullable(),
  windowSource: ContextWindowSourceSchema.nullable(),
  /** floor(0.90 × window) for runtime_probe | assumed_default, = window for provider, null when unknown. */
  limitTokens: z.number().int().positive().nullable(),
  /** usedTokens / windowTokens, 0..1+ */
  share: z.number().nonnegative().nullable(),
  suggestHandoff: z.boolean(),
  costUsd: z.number().nonnegative(),
  costPartial: z.boolean(),
  /** Model that produced usedTokens. */
  measuredModelId: z.string().nullable(),
});
export type ContextMeter = z.infer<typeof ContextMeterSchema>;

export const HANDOFF_MODES = ["agent", "manual"] as const;
export const HANDOFF_STATUSES = ["generating", "ready", "failed", "cancelled", "confirmed"] as const;
export const HandoffSchema = z.object({
  id: z.uuid(),
  mode: z.enum(HANDOFF_MODES),
  status: z.enum(HANDOFF_STATUSES),
  draft: z.string().nullable(),
  error: z.object({ code: z.string(), message: z.string() }).nullable(),
  turnId: z.uuid().nullable(),
  toConversationId: z.uuid().nullable(),
  createdAt: IsoDateTimeSchema,
});
export type Handoff = z.infer<typeof HandoffSchema>;

export const ConversationSummarySchema = z.object({
  id: z.uuid(),
  agent: z.object({ id: z.uuid(), name: z.string(), deleted: z.boolean() }),
  title: z.string(),
  titleSource: TitleSourceSchema,
  status: ConversationStatusSchema,
  archived: z.boolean(),
  createdAt: IsoDateTimeSchema,
  lastActivityAt: IsoDateTimeSchema,
  pendingCount: z.number().int().nonnegative(),
  meter: ContextMeterSchema,
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const PendingMessageSchema = z.object({
  id: z.uuid(),
  ordinal: z.number().int().positive(),
  text: z.string(),
  createdAt: IsoDateTimeSchema,
});
export type PendingMessage = z.infer<typeof PendingMessageSchema>;

export const ConversationLinkSchema = z.object({ id: z.uuid(), title: z.string() });

export const ConversationDetailSchema = ConversationSummarySchema.extend({
  seedNote: z.string().nullable(),
  continuesFrom: ConversationLinkSchema.nullable(),
  continuedBy: ConversationLinkSchema.nullable(),
  activeTurn: z.object({ id: z.uuid(), number: z.number().int().positive(), kind: TurnKindSchema, state: ExecutionStateSchema }).nullable(),
  /** Oldest first. */
  pending: z.array(PendingMessageSchema),
  canSend: z.boolean(),
  sendBlockedReason: z.object({ code: ErrorCodeSchema, message: z.string() }).nullable(),
  /** Conversation events, for topic subscription. */
  lastSeq: z.number().int().nonnegative(),
  /** Latest non-final handoff, if any. */
  handoff: HandoffSchema.nullable(),
});
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

/** Chat-relevant execution event types returned in `ConversationTurn.events` (contracts/rest-api.md). */
export const CHAT_EVENT_TYPES = [
  "conversation.message_delivered",
  "execution.state_changed",
  "agent.message",
  "platform.reminder",
  "tool.requested",
  "tool.authorized",
  "tool.denied",
  "tool.held",
  "tool.executing",
  "tool.succeeded",
  "tool.failed",
  "tool.outcome_unknown",
  "approval.requested",
  "approval.decided",
  "visual.captured",
  "resource.in_use",
  "resource.unavailable",
  "limit.reached",
  "execution.result",
  "execution.error",
  "warning",
] as const;

export const ConversationTurnSchema = z.object({
  /** Execution id. */
  id: z.uuid(),
  number: z.number().int().positive(),
  kind: TurnKindSchema,
  state: ExecutionStateSchema,
  usedTools: z.boolean(),
  excludedFromContext: z.boolean(),
  createdAt: IsoDateTimeSchema,
  endedAt: IsoDateTimeSchema.nullable(),
  usage: ExecutionUsageSchema,
  /** Execution events, for `execution:<id>` subscription. */
  lastSeq: z.number().int().nonnegative(),
  /** Chat-relevant execution events, seq order (validated by ExecutionEventSchema on the client). */
  events: z.array(z.record(z.string(), z.unknown())),
});
export type ConversationTurn = z.infer<typeof ConversationTurnSchema>;

// ── bodies / queries ─────────────────────────────────────────────────────────────────────────────────────────────
const MessageText = z.string().trim().min(1).max(MAX_MESSAGE_CHARS);
const Title = z.string().trim().min(1).max(MAX_TITLE_CHARS);

/** `POST /conversations/:id/messages` */
export const SendMessageBodySchema = z.object({ text: MessageText, clientMessageId: z.uuid() }).strict();
export type SendMessageBody = z.infer<typeof SendMessageBodySchema>;
/** `POST /agents/:agentId/conversations` */
export const CreateConversationBodySchema = SendMessageBodySchema;
export type CreateConversationBody = SendMessageBody;

export const ConversationPatchSchema = z
  .object({ title: Title.optional(), archived: z.boolean().optional() })
  .strict()
  .refine((v) => v.title !== undefined || v.archived !== undefined, { message: "nothing to change" });
export type ConversationPatch = z.infer<typeof ConversationPatchSchema>;

export const ConversationListQuerySchema = z.object({
  archived: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).optional(),
});
export type ConversationListQuery = z.infer<typeof ConversationListQuerySchema>;
export const ConversationListSchema = pageOf(ConversationSummarySchema);

export const TurnsQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});
export type TurnsQuery = z.infer<typeof TurnsQuerySchema>;
export const TurnsPageSchema = z.object({ turns: z.array(ConversationTurnSchema), nextBefore: z.number().int().positive().nullable() });
export type TurnsPage = z.infer<typeof TurnsPageSchema>;

export const ConversationEventsQuerySchema = z.object({
  afterSeq: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(500).default(500),
});
export type ConversationEventsQuery = z.infer<typeof ConversationEventsQuerySchema>;

// ── responses ───────────────────────────────────────────────────────────────────────────────────────────────────
const TurnRef = z.object({ id: z.uuid(), number: z.number().int().positive() });

export const CreateConversationResponseSchema = z.object({
  conversation: ConversationDetailSchema,
  message: z.object({ id: z.uuid(), status: z.literal("delivered") }),
  turn: TurnRef,
});
export type CreateConversationResponse = z.infer<typeof CreateConversationResponseSchema>;

export const SendMessageResponseSchema = z.object({
  message: z.object({ id: z.uuid(), ordinal: z.number().int().positive(), status: z.enum(["delivered", "pending"]) }),
  turn: TurnRef.nullable(),
});
export type SendMessageResponse = z.infer<typeof SendMessageResponseSchema>;

export const StopConversationResponseSchema = z.object({
  discarded: z.array(z.object({ id: z.uuid(), text: z.string() })),
  turn: z.object({ id: z.uuid(), state: ExecutionStateSchema }).nullable(),
});
export type StopConversationResponse = z.infer<typeof StopConversationResponseSchema>;

export const ResumeConversationResponseSchema = z.object({ turn: TurnRef });
export type ResumeConversationResponse = z.infer<typeof ResumeConversationResponseSchema>;

// ── handoff ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const HandoffCreateBodySchema = z.object({ mode: z.enum(HANDOFF_MODES) }).strict();
export type HandoffCreateBody = z.infer<typeof HandoffCreateBodySchema>;
export const HandoffConfirmBodySchema = z.object({ note: z.string().trim().min(1).max(MAX_HANDOFF_NOTE_CHARS), title: Title.optional() }).strict();
export type HandoffConfirmBody = z.infer<typeof HandoffConfirmBodySchema>;
export const HandoffConfirmResponseSchema = z.object({ conversation: ConversationDetailSchema });
export type HandoffConfirmResponse = z.infer<typeof HandoffConfirmResponseSchema>;
