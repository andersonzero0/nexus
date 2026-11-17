import { Button } from "@heroui/react";
import { useState } from "react";
import { ErrorState } from "../../shared/ui/states";
import { useRevokeGrant } from "./api";

/** Two-step revoke (no browser confirm): the first press asks, the second revokes. Running tasks lose the access on their next action. */
export function RevokeButton({ grantId, label = "Revoke" }: { grantId: string; label?: string }) {
  const revoke = useRevokeGrant();
  const [asking, setAsking] = useState(false);
  if (revoke.isError) return <ErrorState error={revoke.error} title="Could not revoke" onRetry={() => { revoke.mutate(grantId); }} />;
  return asking ? (
    <span className="flex items-center gap-2" role="group" aria-label="Confirm revoke">
      <Button size="sm" variant="danger" isDisabled={revoke.isPending} onPress={() => { revoke.mutate(grantId, { onSettled: () => { setAsking(false); } }); }}>Confirm: revoke now</Button>
      <Button size="sm" variant="secondary" onPress={() => { setAsking(false); }}>Keep</Button>
    </span>
  ) : (
    <Button size="sm" variant="danger-soft" onPress={() => { setAsking(true); }}>{label}</Button>
  );
}
