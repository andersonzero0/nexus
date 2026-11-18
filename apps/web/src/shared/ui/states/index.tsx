import { Alert, Button, Skeleton, Spinner } from "@heroui/react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError } from "../../api/client";
import { EmptyCompanion } from "../../personality/slots";
import { StatusIcons } from "../icons";

/**
 * Explicit loading / empty / error / success states (FR-062). Every feature view renders through these so
 * no screen can be blank, stuck, or silent about a failure.
 */

export function LoadingState({ label = "Loading…", skeleton = false }: { label?: string; skeleton?: boolean }) {
  return (
    <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-3 p-8 text-muted" data-state="loading">
      {skeleton ? (
        <div className="w-full max-w-md space-y-3" aria-hidden="true">
          <Skeleton className="h-4 w-3/5 rounded-lg" />
          <Skeleton className="h-4 w-full rounded-lg" />
          <Skeleton className="h-4 w-4/5 rounded-lg" />
        </div>
      ) : (
        <span aria-hidden="true">
          <Spinner size="md" />
        </span>
      )}
      <span>{label}</span>
    </div>
  );
}

export function EmptyState({ title, description, action, companion }: { title: string; description?: ReactNode; action?: ReactNode; companion?: string }) {
  return (
    <section className="flex flex-col items-center gap-2 p-10 text-center" data-state="empty" aria-label={title}>
      {companion ? <EmptyCompanion variant={companion} /> : null}
      <span className="mb-1 flex size-10 items-center justify-center rounded-full bg-[var(--nx-surface-3)] text-[var(--nx-ink-2)]" aria-hidden="true">
        <StatusIcons.dashed size="lg" />
      </span>
      <h2 className="text-[length:var(--nx-text-lg)]">{title}</h2>
      {description ? <p className="max-w-prose text-[var(--nx-ink-2)]">{description}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </section>
  );
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "NETWORK_ERROR") return "Cannot reach the NEXUS server. Check that it is running.";
    return error.message;
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function ErrorState({ error, title = "Something went wrong", onRetry }: { error: unknown; title?: string; onRetry?: () => void }) {
  return (
    <div role="alert" data-state="error" className="p-4">
      <Alert status="danger">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{title}</Alert.Title>
          <Alert.Description>{errorMessage(error)}</Alert.Description>
          {onRetry ? (
            <Button size="sm" variant="secondary" className="mt-2" onPress={onRetry}>
              Try again
            </Button>
          ) : null}
        </Alert.Content>
      </Alert>
    </div>
  );
}

export function SuccessState({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <div role="status" data-state="success" className="p-4">
      <Alert status="success">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>{title}</Alert.Title>
          {description ? <Alert.Description>{description}</Alert.Description> : null}
        </Alert.Content>
      </Alert>
    </div>
  );
}

/** Renders a TanStack Query result through the four explicit states. */
export function QueryState<T>({
  query,
  isEmpty,
  empty,
  loadingLabel,
  children,
}: {
  query: Pick<UseQueryResult<T>, "data" | "error" | "isPending" | "isError" | "refetch">;
  isEmpty?: (data: T) => boolean;
  empty: { title: string; description?: ReactNode; action?: ReactNode; companion?: string };
  loadingLabel?: string;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingState {...(loadingLabel ? { label: loadingLabel } : {})} skeleton />;
  if (query.isError) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  const data = query.data as T;
  if (isEmpty?.(data)) return <EmptyState {...empty} />;
  return <>{children(data)}</>;
}

export { PageLayout } from "./page-layout";
