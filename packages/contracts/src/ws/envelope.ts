import { z } from "zod";

export const MAX_SUBSCRIPTIONS = 200;
export const SERVER_PING_INTERVAL_MS = 15_000;
export const CLIENT_SILENCE_TIMEOUT_MS = 45_000;

/** WebSocket close codes (contracts/websocket-protocol.md). */
export const WS_CLOSE = {
  UNAUTHENTICATED: 4401,
  ORIGIN_REJECTED: 4403,
  HEARTBEAT_TIMEOUT: 4408,
  TOO_MANY_SUBSCRIPTIONS: 4429,
  SERVER_RESTARTING: 1012,
} as const;

const STATIC_TOPICS = ["executions", "approvals", "environments", "resources", "dashboard", "conversations"] as const;

export const TopicSchema = z.union([
  z.enum(STATIC_TOPICS),
  z.templateLiteral(["execution:", z.uuid()]),
  z.templateLiteral(["conversation:", z.uuid()]),
]);
export type Topic = z.infer<typeof TopicSchema>;

export const isExecutionTopic = (t: string): t is `execution:${string}` => t.startsWith("execution:");
export const executionIdOf = (t: `execution:${string}`): string => t.slice("execution:".length);

export const isConversationTopic = (t: string): t is `conversation:${string}` => t.startsWith("conversation:");
export const conversationIdOf = (t: `conversation:${string}`): string => t.slice("conversation:".length);

export const ClientFrameSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("subscribe"), id: z.string().min(1).max(128), topic: TopicSchema, afterSeq: z.number().int().nonnegative().optional() }),
  z.object({ op: z.literal("unsubscribe"), id: z.string().min(1).max(128), topic: TopicSchema }),
  z.object({ op: z.literal("ping"), id: z.string().min(1).max(128) }),
]);
export type ClientFrame = z.infer<typeof ClientFrameSchema>;

/** Execution events and summary DTOs are validated by their own schemas; the envelope only checks shape. */
export const NexusEventPayloadSchema = z.record(z.string(), z.unknown());

export const ServerFrameSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("subscribed"), id: z.string(), topic: TopicSchema, snapshot: z.unknown().optional() }),
  z.object({ op: z.literal("event"), topic: TopicSchema, seq: z.number().int().nonnegative().optional(), event: NexusEventPayloadSchema }),
  z.object({ op: z.literal("backfill_complete"), topic: TopicSchema, lastSeq: z.number().int().nonnegative() }),
  z.object({ op: z.literal("error"), id: z.string().optional(), code: z.string(), message: z.string() }),
  z.object({ op: z.literal("pong"), id: z.string() }),
]);
export type ServerFrame = z.infer<typeof ServerFrameSchema>;
