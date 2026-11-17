import type { LifecycleConfirmation } from "@nexus/contracts";
import { useState } from "react";
import { useLifecycleAction } from "./api";
import { parseConfirmation, type LifecycleAction } from "./model";

export interface PendingConfirmation {
  readonly action: LifecycleAction;
  /** Undefined = the first, local "are you sure" of a delete; set once the server listed what is in use. */
  readonly confirmation?: LifecycleConfirmation;
}

/**
 * Stop / restart / delete of one environment with the confirmation flow. `stop` and `restart` go straight to the server
 * (which asks when tasks use the environment); `delete` always asks first. The dialog state lives here so a row and
 * the detail view behave identically.
 */
export function useEnvironmentLifecycle(environmentId: string, onDeleted?: () => void) {
  const mutations = { stop: useLifecycleAction("stop"), restart: useLifecycleAction("restart"), delete: useLifecycleAction("delete") };
  const [pending, setPending] = useState<PendingConfirmation | null>(null);

  const run = (action: LifecycleAction, confirmToken?: string): void => {
    mutations[action].mutate(confirmToken ? { id: environmentId, confirmToken } : { id: environmentId }, {
      onSuccess: () => {
        setPending(null);
        if (action === "delete") onDeleted?.();
      },
      onError: (e) => {
        const c = parseConfirmation(e);
        if (c) setPending({ action, confirmation: c });
      },
    });
  };

  const active = pending ? mutations[pending.action] : undefined;
  const failed = Object.values(mutations).find((m) => m.isError && !parseConfirmation(m.error));
  return {
    pending,
    busy: Object.values(mutations).some((m) => m.isPending),
    /** A failure that is not the confirmation request itself. */
    error: failed?.error ?? null,
    request: (action: LifecycleAction): void => {
      if (action === "delete") setPending({ action });
      else run(action);
    },
    confirm: (): void => {
      if (!pending) return;
      run(pending.action, pending.confirmation?.confirmToken);
    },
    cancel: (): void => {
      setPending(null);
      for (const m of Object.values(mutations)) m.reset();
    },
    dialogError: active?.isError && !parseConfirmation(active.error) ? active.error : undefined,
  };
}
