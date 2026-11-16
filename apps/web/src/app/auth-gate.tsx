import { AuthStateSchema } from "@nexus/contracts";
import { useQuery } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { LoginPage, SetupPage } from "../features/settings/auth/auth-forms";
import { ErrorState, LoadingState } from "../shared/ui/states";
import { AUTH_STATE_KEY, useApi, useWs } from "./providers";

/** Renders children only for an authenticated session; otherwise first-run setup or login. */
export function AuthGate({ children }: { children: ReactNode }) {
  const api = useApi();
  const ws = useWs();
  const query = useQuery({ queryKey: AUTH_STATE_KEY, queryFn: () => api.get("/auth/state", { schema: AuthStateSchema }), staleTime: 0 });
  const authenticated = query.data?.authenticated === true;

  useEffect(() => {
    if (!authenticated) return;
    ws.connect();
    return () => { ws.close(); };
  }, [authenticated, ws]);

  if (query.isPending) return <LoadingState label="Starting NEXUS…" />;
  if (query.isError) return <ErrorState error={query.error} title="Cannot load NEXUS" onRetry={() => void query.refetch()} />;
  if (query.data.setupRequired) return <SetupPage />;
  if (!query.data.authenticated) return <LoginPage />;
  return <>{children}</>;
}
