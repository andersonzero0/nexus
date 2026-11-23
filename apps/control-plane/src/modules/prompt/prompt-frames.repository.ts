import { Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "../../infra/db/client.js";
import { conversationPromptFrames } from "../../infra/db/schema/index.js";

export type FrameRow = typeof conversationPromptFrames.$inferSelect;

/** What a frame's key is made of: a change in one part decides what is refreshed (R12). All parts are plain data, never text. */
export interface FrameKeyParts {
  /** agent version, prompt-settings rev, grants digest and integration description inputs: they change the tool set and the card. */
  readonly setup: string;
  /** `agents.memory_owner_rev`: the owner changed memory since the frame was built. */
  readonly ownerRev: number;
  readonly baseVersion: number;
  /** The date in the owner's time zone. */
  readonly day: string;
}

export const encodeFrameKey = (p: FrameKeyParts): string => JSON.stringify([p.setup, p.ownerRev, p.baseVersion, p.day]);
export function decodeFrameKey(key: string): FrameKeyParts | undefined {
  try {
    const a = JSON.parse(key) as unknown;
    if (Array.isArray(a) && typeof a[0] === "string" && typeof a[1] === "number" && typeof a[2] === "number" && typeof a[3] === "string") return { setup: a[0], ownerRev: a[1], baseVersion: a[2], day: a[3] };
  } catch {
    // an unreadable key is treated as a stale frame
  }
  return undefined;
}

/** Persistence of `conversation_prompt_frames`: the selections a conversation keeps stable between its turns (FR-004). */
@Injectable()
export class PromptFramesRepository {
  async find(tx: DbOrTx, conversationId: string): Promise<FrameRow | undefined> {
    return (await tx.select().from(conversationPromptFrames).where(eq(conversationPromptFrames.conversationId, conversationId)).limit(1))[0];
  }

  /** The tools part of a frame: the selection made for the conversation and what `tools.find` added since. */
  async setTools(tx: DbOrTx, conversationId: string, toolKeys: readonly string[], toolsFound: readonly string[]): Promise<void> {
    await tx.update(conversationPromptFrames).set({ toolKeys: [...toolKeys], toolsFound: [...toolsFound] }).where(eq(conversationPromptFrames.conversationId, conversationId));
  }

  async upsert(tx: DbOrTx, row: Omit<FrameRow, "builtAt" | "refreshedAt"> & { builtAt?: Date; refreshedAt?: Date }): Promise<void> {
    const now = new Date();
    const values = { ...row, builtAt: row.builtAt ?? now, refreshedAt: row.refreshedAt ?? now };
    await tx.insert(conversationPromptFrames).values(values).onConflictDoUpdate({
      target: conversationPromptFrames.conversationId,
      set: { frameKey: values.frameKey, requestText: values.requestText, memoryItemIds: values.memoryItemIds, memoryLayerText: values.memoryLayerText, memoryOwnerRev: values.memoryOwnerRev, toolKeys: values.toolKeys, toolsFound: values.toolsFound, refreshedAt: values.refreshedAt, refreshReason: values.refreshReason },
    });
  }
}
