import { parseConversationParam, parseOpen } from "../features/workspace/side/open-param";

export type LegacyTarget = { to: "/c/$conversationId"; params: { conversationId: string } } | { to: "/map"; search: { open: string } };

/**
 * Where an old `/?open=…&conversation=…` link goes now that Home is the conversation and the canvas lives at `/map`.
 * Invalid values are dropped (never trusted); `null` means stay on Home.
 */
export function legacyTarget(search: { open?: unknown; conversation?: unknown }): LegacyTarget | null {
  const open = parseOpen(search.open);
  if (!open) return null;
  const conversationId = parseConversationParam(search.conversation, open);
  return conversationId ? { to: "/c/$conversationId", params: { conversationId } } : { to: "/map", search: { open } };
}
