import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";

/**
 * Same-browser sync (gap G1, contracts/backend-usage.md): when a mutation succeeds in one tab, every other tab of this browser
 * invalidates the same query keys right away instead of waiting for the visible-only poll. The message never carries data —
 * only the keys to refetch — and is Zod-validated on receipt (Principle V).
 */
export const SYNC_CHANNEL = "nexus.sync";

const KeyPartSchema = z.union([z.string().max(200), z.number(), z.boolean(), z.null()]);
export const SyncMessageSchema = z.object({ type: z.literal("invalidate"), keys: z.array(z.array(KeyPartSchema).min(1).max(8)).min(1).max(20) }).strict();
export type SyncMessage = z.infer<typeof SyncMessageSchema>;

let sender: BroadcastChannel | null | undefined;
const getSender = (): BroadcastChannel | null => {
  if (sender !== undefined) return sender;
  sender = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(SYNC_CHANNEL);
  return sender;
};
/** Test seam: forget the cached sender so a stubbed `BroadcastChannel` is picked up. */
export const resetSyncSender = (): void => {
  sender?.close();
  sender = undefined;
};

const isPlainKey = (key: QueryKey): key is readonly (string | number | boolean | null)[] => key.length > 0 && key.every((p) => p === null || ["string", "number", "boolean"].includes(typeof p));

/** Tells the other tabs which query keys changed. Keys with non-primitive parts are skipped (they could carry data). No-op without BroadcastChannel. */
export function notifyInvalidate(keys: readonly QueryKey[]): void {
  const channel = getSender();
  if (!channel) return;
  const plain = keys.filter(isPlainKey).map((k) => [...k]);
  if (plain.length === 0) return;
  try {
    channel.postMessage({ type: "invalidate", keys: plain } satisfies SyncMessage);
  } catch {
    /* channel closed: other tabs fall back to the poll */
  }
}

/** Invalidates locally and notifies the other tabs; used in the success callback of every mutation. */
export function invalidateAndSync(qc: QueryClient, ...keys: readonly QueryKey[]): Promise<void> {
  notifyInvalidate(keys);
  return Promise.all(keys.map((queryKey) => qc.invalidateQueries({ queryKey }))).then(() => undefined);
}

/**
 * Listens for other tabs' invalidations. Malformed messages are ignored. It listens on the SAME channel object that posts: a channel
 * never receives its own messages, whereas a second object in this tab would echo every local invalidation back and restart refetches.
 */
export function useSyncChannel(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const channel = getSender();
    if (!channel) return;
    const onMessage = (ev: MessageEvent<unknown>): void => {
      const parsed = SyncMessageSchema.safeParse(ev.data);
      if (!parsed.success) return;
      for (const queryKey of parsed.data.keys) void qc.invalidateQueries({ queryKey });
    };
    channel.addEventListener("message", onMessage);
    return () => {
      channel.removeEventListener("message", onMessage);
    };
  }, [qc]);
}
