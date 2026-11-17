import { Button } from "@heroui/react";
import type { LifecycleConfirmation } from "@nexus/contracts";
import { Link } from "@tanstack/react-router";
import { Dialog } from "../../shared/ui/dialog";
import { ErrorState } from "../../shared/ui/states";
import { describeConfirmation, type LifecycleAction } from "./model";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly action: LifecycleAction;
  /** Name of the environment (or resource) the action is about. */
  readonly environmentName: string;
  /** `resource`: deleting a manually registered resource instead of an environment. */
  readonly kind?: "environment" | "resource";
  /** Present once the server said tasks are using the environment (`409 CONFIRMATION_REQUIRED`). */
  readonly confirmation?: LifecycleConfirmation | undefined;
  /** Agents that hold access (shown for delete before the server is even asked). */
  readonly agentsWithAccess?: readonly string[];
  readonly busy?: boolean;
  readonly error?: unknown;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}

/**
 * Confirmation for stop / restart / delete (FR-026). Delete always asks once (it cannot be undone); any action asks again
 * with the list of running tasks when the server reports some are using the environment.
 */
export function ConfirmDialog({ open, action, environmentName, kind = "environment", confirmation, agentsWithAccess = [], busy = false, error, onConfirm, onCancel }: ConfirmDialogProps) {
  const view = confirmation ? describeConfirmation(action, confirmation) : undefined;
  const title = view?.title ?? `Delete ${environmentName}?`;
  const what = kind === "resource" ? "resource" : "environment";
  const agents = view ? view.agentsLosingAccess : agentsWithAccess;
  return (
    <Dialog open={open} title={title} onClose={onCancel}>
      <div className="flex flex-col gap-3" data-testid="confirm-dialog">
        {view ? (
          <>
            <p role="alert">{view.summary}</p>
            <ul className="flex flex-col gap-1" aria-label="Tasks affected" data-testid="affected-executions">
              {view.executions.map((e) => (
                <li key={e.id} className="text-sm">
                  <Link to="/executions/$executionId" params={{ executionId: e.id }} className="underline">{e.label}</Link>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>
            {kind === "resource"
              ? `${environmentName} will be removed from the registry. The agents themselves are not changed.`
              : `${environmentName} and everything in it will be removed. Its resources disappear from the registry; the agents themselves are not changed.`}
          </p>
        )}
        {action === "delete" && agents.length > 0 ? (
          <p className="text-sm" data-testid="agents-losing-access">
            Agents that lose access: <strong>{agents.join(", ")}</strong>.
          </p>
        ) : null}
        {error ? <ErrorState error={error} title="Could not complete the action" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={onCancel}>Cancel</Button>
          <Button variant="danger-soft" isDisabled={busy} onPress={onConfirm}>
            {view?.confirmLabel ?? `Delete ${what}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
