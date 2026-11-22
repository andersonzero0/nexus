import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { ApiClient, ApiError } from "../shared/api/client";
import { AnnouncerProvider } from "../shared/a11y/announcer";
import { PersonalityProvider } from "../shared/personality/provider";
import { useSyncChannel } from "../shared/sync/broadcast";
import { ToastProvider } from "../shared/ui/toast";
import { NexusWs } from "../shared/ws/client";

export const ApiContext = createContext<ApiClient | null>(null);
export const WsContext = createContext<NexusWs | null>(null);

export function useApi(): ApiClient {
  const api = useContext(ApiContext);
  if (!api) throw new Error("useApi must be used inside <Providers>");
  return api;
}

export function useWs(): NexusWs {
  const ws = useContext(WsContext);
  if (!ws) throw new Error("useWs must be used inside <Providers>");
  return ws;
}

export const AUTH_STATE_KEY = ["auth", "state"] as const;

function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 2,
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** Listens for other tabs' invalidations; must sit inside the QueryClientProvider. */
function SyncChannelMount() {
  useSyncChannel();
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const queryClient = useMemo(makeQueryClient, []);
  const api = useMemo(
    () =>
      new ApiClient({
        onUnauthenticated: () => {
          void queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
        },
      }),
    [queryClient],
  );
  const ws = useMemo(() => {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return new NexusWs({
      url: `${proto}//${location.host}/api/ws`,
      fetchEventsAfter: async (executionId, afterSeq) => {
        const res = await fetch(`/api/executions/${executionId}/events?afterSeq=${String(afterSeq)}`, { credentials: "same-origin" });
        if (!res.ok) return [];
        return (await res.json()) as Array<Record<string, unknown> & { seq: number }>;
      },
      fetchConversationEventsAfter: async (conversationId, afterSeq) => {
        const res = await fetch(`/api/conversations/${conversationId}/events?afterSeq=${String(afterSeq)}`, { credentials: "same-origin" });
        if (!res.ok) return [];
        return (await res.json()) as Array<Record<string, unknown> & { seq: number }>;
      },
      onUnauthenticated: () => {
        void queryClient.invalidateQueries({ queryKey: AUTH_STATE_KEY });
      },
    });
  }, [queryClient]);

  useEffect(() => () => { ws.close(); }, [ws]);

  return (
    <QueryClientProvider client={queryClient}>
      <ApiContext.Provider value={api}>
        <WsContext.Provider value={ws}>
          <AnnouncerProvider>
            <SyncChannelMount />
            <PersonalityProvider>
              <ToastProvider>{children}</ToastProvider>
            </PersonalityProvider>
          </AnnouncerProvider>
        </WsContext.Provider>
      </ApiContext.Provider>
    </QueryClientProvider>
  );
}
