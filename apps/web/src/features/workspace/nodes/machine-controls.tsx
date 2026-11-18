import { useEffect, useRef, useState } from "react";
import { PlayIcon, RestartIcon, StopIcon, EditIcon, DeleteIcon } from "../../../shared/ui/icons";
import { useEnvironment, useEnvironmentAction, useEnvironmentTemplates } from "../../environments/api";
import { ConfirmDialog } from "../../environments/confirm-dialog";
import { EditEnvironmentDialog } from "../../environments/edit-dialog";
import { useEnvironmentLifecycle } from "../../environments/lifecycle-controls";
import { useWorkspaceActions } from "../actions";
import { machineActions, type MachineActionState } from "../model/machine-actions";
import type { EnvironmentBlock } from "../model/types";

export type MachineActionKey = "start" | "stop" | "restart" | "edit" | "delete";

/** Presentational: only the buttons the state allows (disabled ones are not rendered, so a screen reader hears what can be done). */
export function MachineActionButtons({ name, actions, onAction, compact = false }: { name: string; actions: MachineActionState; onAction: (a: MachineActionKey) => void; compact?: boolean }) {
  const items: ReadonlyArray<{ key: MachineActionKey; label: string; Icon: typeof PlayIcon }> = [
    { key: "start", label: "Start", Icon: PlayIcon },
    { key: "stop", label: "Stop", Icon: StopIcon },
    { key: "restart", label: "Restart", Icon: RestartIcon },
    { key: "edit", label: "Edit", Icon: EditIcon },
    { key: "delete", label: "Delete", Icon: DeleteIcon },
  ];
  const offered = items.filter((i) => actions[i.key]);
  if (offered.length === 0) {
    return actions.transitioning ? <p className="nx-block-note" role="status" data-testid="machine-busy">Working on it…</p> : null;
  }
  return (
    <div className={`nodrag nopan nx-machine-actions${compact ? " nx-machine-actions-compact" : ""}`} role="group" aria-label={`Actions for ${name}`} data-testid="machine-actions">
      {offered.map(({ key, label, Icon }) => (
        <button
          key={key}
          type="button"
          className="nx-machine-action"
          data-action={key}
          aria-label={`${label} ${name}`}
          title={`${label} ${name}`}
          onClick={() => {
            onAction(key);
          }}
        >
          <Icon size="sm" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

type Runnable = "start" | "stop" | "restart" | "edit";

/**
 * Does ONE requested action (it owns the mutations, the lookups and the dialogs, which are only needed once somebody presses a button —
 * 50 machine blocks must not each carry them while nothing is being done). Reports back when the action is over.
 */
function MachineActionRunner({ block, action, onDone }: { block: EnvironmentBlock; action: Runnable; onDone: (error?: unknown) => void }) {
  const detail = useEnvironment(block.id);
  const templates = useEnvironmentTemplates();
  const start = useEnvironmentAction("start");
  const life = useEnvironmentLifecycle(block.id);
  const began = useRef(false);
  useEffect(() => {
    if (began.current) return;
    began.current = true;
    if (action === "start") start.mutate(block.id, { onSettled: (_d, err) => { onDone(err ?? undefined); } });
    else if (action === "stop" || action === "restart") life.request(action);
    // runs once, when the action is chosen
  }, []);
  // stop / restart are over when nothing is in flight and no confirmation is waiting
  const sawWork = useRef(false);
  useEffect(() => {
    if (action !== "stop" && action !== "restart") return;
    if (life.busy || life.pending !== null) sawWork.current = true;
    else if (sawWork.current) onDone(life.error ?? undefined);
  }, [action, life.busy, life.pending, life.error, onDone]);
  const env = detail.data;
  const template = (templates.data ?? []).find((t) => t.id === env?.templateId);
  return (
    <>
      {action === "edit" && env ? <EditEnvironmentDialog open environment={env} template={template} onClose={() => { onDone(); }} /> : null}
      <ConfirmDialog
        open={life.pending !== null}
        action={life.pending?.action ?? "stop"}
        environmentName={block.name}
        confirmation={life.pending?.confirmation}
        agentsWithAccess={block.agentsWithAccess}
        busy={life.busy}
        error={life.dialogError}
        onConfirm={life.confirm}
        onCancel={() => {
          life.cancel();
          onDone();
        }}
      />
    </>
  );
}

/**
 * Start / Stop / Restart / Edit / Delete of one machine with the existing confirmations: stop, restart and delete ask again, listing the
 * tasks that are using it, when the server says so (`409 CONFIRMATION_REQUIRED`); delete also lists the agents that lose access.
 * Nothing disappears locally: the block changes only when the server's data does.
 */
export function MachineControls({ block, compact = false }: { block: EnvironmentBlock; compact?: boolean }) {
  const { requestDelete } = useWorkspaceActions();
  const [running, setRunning] = useState<Runnable | null>(null);
  const [error, setError] = useState<unknown>(undefined);
  const actions = machineActions(block.status, running !== null);
  const onAction = (a: MachineActionKey): void => {
    setError(undefined);
    if (a === "delete") requestDelete(block);
    else setRunning(a);
  };
  return (
    <>
      <MachineActionButtons name={block.name} actions={actions} onAction={onAction} compact={compact} />
      {error ? (
        <p role="alert" className="nx-block-reason nodrag">
          {error instanceof Error ? error.message : "The action failed."}
        </p>
      ) : null}
      {running ? (
        <MachineActionRunner
          key={running}
          block={block}
          action={running}
          onDone={(err) => {
            setRunning(null);
            if (err) setError(err);
          }}
        />
      ) : null}
    </>
  );
}
