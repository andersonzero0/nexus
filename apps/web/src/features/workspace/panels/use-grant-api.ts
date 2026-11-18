import { useMemo } from "react";
import { useCreateGrant, usePatchGrant, useRevokeGrant } from "../../permissions/api";
import type { GrantApi } from "../model/machine-grant-plan";

/** The audited grant endpoints behind the canvas, shaped for the all-or-nothing planner (`machine-grant-plan.ts`). */
export function useGrantApi(): GrantApi {
  const create = useCreateGrant();
  const patch = usePatchGrant();
  const revoke = useRevokeGrant();
  const [c, p, r] = [create.mutateAsync, patch.mutateAsync, revoke.mutateAsync];
  return useMemo<GrantApi>(
    () => ({
      create: (body) => c(body),
      patch: (id, body) => p({ id, body }),
      revoke: async (id) => {
        await r(id);
      },
    }),
    [c, p, r],
  );
}
