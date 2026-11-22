import type { ContextWindowSource } from "@nexus/contracts";
import { computeMeter, estimateMessageTokens, shouldRefuse } from "@nexus/domain";
import { NexusError } from "../../common/errors.js";
import type { ValidatedSubmission } from "../executions/submission-core.js";
import { conversationMessages, conversations } from "../../infra/db/schema/index.js";

export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof conversationMessages.$inferSelect;

/** What the meter and the send checks need to know about the window of the agent's CURRENT model. */
export interface ModelWindow {
  readonly windowTokens: number | null;
  readonly windowSource: ContextWindowSource | null;
}

export const UNKNOWN_WINDOW: ModelWindow = { windowTokens: null, windowSource: null };

export const HANDOFF_GENERATING_MESSAGE = "The agent is writing a handoff note. Wait for it or cancel it.";
export const AGENT_DELETED_MESSAGE = "This agent was deleted; its conversations are read-only";

export const encodeCursor = (t: Date, id: string): string => Buffer.from(JSON.stringify({ t: t.toISOString(), id })).toString("base64url");
export function decodeCursor(cursor: string): { t: Date; id: string } | undefined {
  try {
    const o = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { t?: string; id?: string };
    if (typeof o.t !== "string" || typeof o.id !== "string" || Number.isNaN(Date.parse(o.t))) return undefined;
    return { t: new Date(o.t), id: o.id };
  } catch {
    return undefined;
  }
}

/** The window of the validated agent's current model, with where the number came from (R10). */
export const windowOfModel = (v: ValidatedSubmission): ModelWindow =>
  v.model?.contextWindow ? { windowTokens: v.model.contextWindow, windowSource: (v.model.contextWindowSource as ModelWindow["windowSource"]) ?? "provider" } : UNKNOWN_WINDOW;

/** FR-028: refuse what would not fit. `used` is what the conversation holds now; `texts` everything that would be added. */
export function assertFits(used: number, window: ModelWindow, texts: readonly string[]): void {
  const meter = computeMeter({ usedTokens: used, windowTokens: window.windowTokens, windowSource: window.windowSource, costUsd: 0, costPartial: false, measuredModelId: null });
  const estimate = texts.reduce((n, t) => n + estimateMessageTokens(t), 0);
  if (shouldRefuse(meter, estimate)) {
    throw new NexusError("CONTEXT_WINDOW_EXCEEDED", "This conversation is too long for the model to take another message. Continue in a new conversation with a handoff note.", {
      context: { usedTokens: used, windowTokens: meter.windowTokens, limitTokens: meter.limitTokens, estimateTokens: estimate },
    });
  }
}
