import { z } from "zod";
import { ContextMeterSchema, ConversationSummarySchema, HandoffSchema } from "../rest/conversations.js";
import { ExecutionStateSchema } from "./events.js";

/** Conversation event catalog (contracts/websocket-protocol.md). Persisted in `conversation_events`; all text redacted. */
export const CONVERSATION_ACTORS = ["user", "platform", "agent"] as const;

const base = {
  id: z.uuid(),
  conversationId: z.uuid(),
  seq: z.number().int().positive(),
  at: z.iso.datetime({ offset: true }),
  actor: z.enum(CONVERSATION_ACTORS),
  turnId: z.uuid().optional(),
};

const ev = <T extends string, P extends z.ZodRawShape>(type: T, payload: P) =>
  z.object({ ...base, type: z.literal(type), payload: z.object(payload) });
/** Events whose payload IS an existing schema (a note, a meter, a handoff). */
const evOf = <T extends string, P extends z.ZodType>(type: T, payload: P) => z.object({ ...base, type: z.literal(type), payload });

export const AGENT_CHANGE_ASPECTS = ["instructions", "model", "provider", "tools", "grants", "limits", "prompt"] as const;
export const AgentChangeAspectSchema = z.enum(AGENT_CHANGE_ASPECTS);
export type AgentChangeAspect = z.infer<typeof AgentChangeAspectSchema>;

export const NoteSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent_changed"), aspects: z.array(AgentChangeAspectSchema).min(1) }),
  z.object({ kind: z.literal("continue_blocked"), code: z.string(), message: z.string() }),
  z.object({ kind: z.literal("handoff_to"), conversationId: z.uuid(), title: z.string() }),
  z.object({ kind: z.literal("handoff_from"), conversationId: z.uuid(), title: z.string() }),
]);
export type Note = z.infer<typeof NoteSchema>;

/** `handoff.changed` carries no `draft` while the note is still generating. */
export const HandoffChangedPayloadSchema = HandoffSchema.extend({ draft: z.string().nullable() });

export const ConversationEventSchema = z.discriminatedUnion("type", [
  ev("conversation.created", { title: z.string(), agentId: z.uuid(), continuesFromId: z.uuid().optional() }),
  ev("conversation.updated", { title: z.string().optional(), titleSource: z.enum(["auto", "owner"]).optional(), archived: z.boolean().optional() }),
  ev("message.accepted", { messageId: z.uuid(), ordinal: z.number().int().positive(), text: z.string(), status: z.enum(["delivered", "pending"]) }),
  ev("message.delivered", { messageIds: z.array(z.uuid()).min(1), turnId: z.uuid(), stepIndex: z.number().int().nonnegative().nullable() }),
  ev("messages.discarded", { messageIds: z.array(z.uuid()).min(1), reason: z.enum(["stopped", "agent_deleted"]) }),
  ev("turn.started", { turnId: z.uuid(), turnNumber: z.number().int().positive(), kind: z.enum(["reply", "handoff"]) }),
  ev("turn.ended", {
    turnId: z.uuid(),
    state: ExecutionStateSchema,
    usedTools: z.boolean(),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
  }),
  ev("turn.rejected", { turnId: z.uuid(), messageIds: z.array(z.uuid()), code: z.literal("CONTEXT_WINDOW_EXCEEDED") }),
  evOf("note.added", NoteSchema),
  evOf("meter.changed", ContextMeterSchema),
  evOf("handoff.changed", HandoffChangedPayloadSchema),
  ev("conversation.closed", { reason: z.literal("agent_deleted") }),
]);
export type ConversationEvent = z.infer<typeof ConversationEventSchema>;
export type ConversationEventType = ConversationEvent["type"];
export const CONVERSATION_EVENT_TYPES = ConversationEventSchema.options.map((o) => o.shape.type.value) as readonly ConversationEventType[];

/** Deltas of the static `conversations` topic. */
export const ConversationsTopicEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("conversation.summary_changed"), conversation: ConversationSummarySchema }),
  z.object({ type: z.literal("conversation.removed"), conversationId: z.uuid(), agentId: z.uuid() }),
]);
export type ConversationsTopicEvent = z.infer<typeof ConversationsTopicEventSchema>;
