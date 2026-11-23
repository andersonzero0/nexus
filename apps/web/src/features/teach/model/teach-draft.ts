import type { MemoryTeach } from "@nexus/contracts";

export interface TeachDraft {
  readonly content: string;
  readonly type: MemoryTeach["type"];
}

/**
 * "Teach this" starts from what the owner just said: in a conversation, the owner's next message after the reply (the correction, e.g.
 * "no, use the staging folder"). Without one it starts empty. The type defaults to a lesson.
 */
export function teachDraft(nextOwnerMessage: string | null | undefined): TeachDraft {
  return { content: (nextOwnerMessage ?? "").trim(), type: "lesson" };
}

/** The owner message right after the agent entry at `index`, if any (pure view of a chat log). */
export function nextOwnerMessage(entries: ReadonlyArray<{ readonly kind: string; readonly text?: string }>, index: number): string | null {
  for (let i = index + 1; i < entries.length; i++) {
    const e = entries[i];
    if (e?.kind === "user" && typeof e.text === "string") return e.text;
    if (e?.kind === "agent") return null; // the next reply came first: no correction followed this one
  }
  return null;
}

export const teachBody = (draft: TeachDraft, link: { executionId?: string | undefined; conversationId?: string | undefined }): MemoryTeach => ({
  content: draft.content.trim(),
  type: draft.type,
  ...(link.executionId ? { executionId: link.executionId } : {}),
  ...(link.conversationId ? { conversationId: link.conversationId } : {}),
});
