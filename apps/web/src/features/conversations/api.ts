import {
  ConversationDetailSchema,
  ConversationEventSchema,
  ConversationListSchema,
  ConversationSummarySchema,
  CreateConversationResponseSchema,
  HandoffConfirmResponseSchema,
  HandoffSchema,
  ResumeConversationResponseSchema,
  SendMessageResponseSchema,
  StopConversationResponseSchema,
  TurnsPageSchema,
  type ConversationEvent,
  type ConversationTurn,
} from "@nexus/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useApi } from "../../app/providers";
import { invalidateAndSync } from "../../shared/sync/broadcast";

export const conversationKeys = {
  all: ["conversations"] as const,
  list: (agentId: string, archived: boolean) => ["conversations", "list", agentId, archived] as const,
  detail: (id: string) => ["conversations", "detail", id] as const,
  turns: (id: string) => ["conversations", "turns", id] as const,
  events: (id: string) => ["conversations", "events", id] as const,
  /** Execution events of a turn received live (merged with the REST copy by `seq`). */
  live: (turnId: string) => ["conversations", "live", turnId] as const,
};

export function useConversationList(agentId: string, archived: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: conversationKeys.list(agentId, archived),
    queryFn: () => api.get(`/agents/${agentId}/conversations`, { query: { archived, limit: 50 }, schema: ConversationListSchema }),
  });
}

/** The newest conversations across every agent, for the sidebar. Sits under `conversationKeys.all`, so any conversation invalidation refreshes it. */
export function useRecentConversations(limit = 8, poll = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...conversationKeys.all, "recent", limit] as const,
    // a reply ending or an approval arriving in a chat that is not open sends no event here: look again while the tab is visible
    refetchInterval: poll ? 10_000 : false,
    queryFn: () => api.get("/conversations", { query: { limit }, schema: ConversationListSchema }),
  });
}

export function useConversation(id: string) {
  const api = useApi();
  return useQuery({ queryKey: conversationKeys.detail(id), queryFn: () => api.get(`/conversations/${id}`, { schema: ConversationDetailSchema }) });
}

/** Turns newest first, fetched 10 at a time; older ones load on demand (FR-032). Returned oldest first for the chat. */
export function useTurns(id: string) {
  const api = useApi();
  const q = useInfiniteQuery({
    queryKey: conversationKeys.turns(id),
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => api.get(`/conversations/${id}/turns`, { query: { limit: 10, ...(pageParam !== undefined ? { before: pageParam } : {}) }, schema: TurnsPageSchema }),
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  const turns: ConversationTurn[] = q.data ? q.data.pages.flatMap((p) => p.turns).sort((a, b) => a.number - b.number) : [];
  return { ...q, turns };
}

/** Every persisted conversation event (notes, discards, …); the live topic appends to this cache. */
export function useConversationEvents(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: conversationKeys.events(id),
    queryFn: async (): Promise<ConversationEvent[]> => {
      const all: ConversationEvent[] = [];
      for (let after = 0; ; ) {
        const page = await api.get(`/conversations/${id}/events`, { query: { afterSeq: after, limit: 500 }, schema: z.array(ConversationEventSchema) });
        all.push(...page);
        const last = page[page.length - 1];
        if (page.length < 500 || !last) return all;
        after = last.seq;
      }
    },
  });
}

export function useCreateConversation(agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => api.post(`/agents/${agentId}/conversations`, { text, clientMessageId: crypto.randomUUID() }, { schema: CreateConversationResponseSchema }),
    onSuccess: () => invalidateAndSync(qc, ["conversations"]),
  });
}

export function useSendMessage(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (text: string) => api.post(`/conversations/${id}/messages`, { text, clientMessageId: crypto.randomUUID() }, { schema: SendMessageResponseSchema }),
    onSuccess: () => invalidateAndSync(qc, conversationKeys.detail(id)),
  });
}

export function useStopConversation(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/conversations/${id}/stop`, undefined, { schema: StopConversationResponseSchema }),
    onSettled: () => invalidateAndSync(qc, conversationKeys.detail(id)),
  });
}

export function useResumeConversation(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/conversations/${id}/resume`, undefined, { schema: ResumeConversationResponseSchema }),
    onSettled: () => invalidateAndSync(qc, conversationKeys.detail(id)),
  });
}

/** Rename and/or archive (`PATCH /conversations/:id`); lists and the open conversation refresh. */
export function usePatchConversation(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: { title?: string; archived?: boolean }) => api.patch(`/conversations/${id}`, patch, { schema: ConversationSummarySchema }),
    onSuccess: () => invalidateAndSync(qc, conversationKeys.all),
  });
}

/** Deletes the conversation with its turns, captures and blobs (the audit trail stays); the caller closes the view. */
export function useDeleteConversation(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete(`/conversations/${id}`),
    onSuccess: () => invalidateAndSync(qc, conversationKeys.all, ["executions"]),
  });
}

/** Handoff (FR-025..FR-027): the agent writes a note (or the owner does), the owner edits it, and it starts a linked new conversation. */
export function useStartHandoff(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (mode: "agent" | "manual") => api.post(`/conversations/${id}/handoffs`, { mode }, { schema: HandoffSchema }),
    onSettled: () => invalidateAndSync(qc, conversationKeys.detail(id)),
  });
}

export function useCancelHandoff(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (handoffId: string) => api.post(`/conversations/${id}/handoffs/${handoffId}/cancel`, undefined, { schema: HandoffSchema }),
    onSettled: () => invalidateAndSync(qc, conversationKeys.detail(id)),
  });
}

export function useConfirmHandoff(id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ handoffId, note }: { handoffId: string; note: string }) => api.post(`/conversations/${id}/handoffs/${handoffId}/confirm`, { note }, { schema: HandoffConfirmResponseSchema }),
    onSuccess: () => invalidateAndSync(qc, conversationKeys.all),
  });
}
