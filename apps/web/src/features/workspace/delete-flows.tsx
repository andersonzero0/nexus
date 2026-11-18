import type { AgentSummary, ResourceSummary } from "@nexus/contracts";
import { useEffect } from "react";
import { DeleteDialog } from "../agents/dialogs";
import { ConfirmDialog } from "../environments/confirm-dialog";
import { useEnvironmentLifecycle } from "../environments/lifecycle-controls";
import { DeleteResourceDialog } from "../resources/manual-form";
import type { Block } from "./model/types";

function EnvironmentDeleteFlow({ id, name, agentsWithAccess, onClose }: { id: string; name: string; agentsWithAccess: readonly string[]; onClose: () => void }) {
  const life = useEnvironmentLifecycle(id, onClose);
  const request = life.request;
  useEffect(() => {
    request("delete");
    // asked once, when the flow opens (`request` is recreated every render)
  }, []);
  return (
    <ConfirmDialog
      open={life.pending !== null}
      action="delete"
      environmentName={name}
      agentsWithAccess={agentsWithAccess}
      confirmation={life.pending?.confirmation}
      busy={life.busy}
      error={life.dialogError}
      onConfirm={life.confirm}
      onCancel={() => {
        life.cancel();
        onClose();
      }}
    />
  );
}

/** The existing confirmation dialogs, driven from a canvas block. Nothing is removed here — the server's answer is what changes the canvas. */
export function DeleteBlockFlow({ block, onClose }: { block: Block | null; onClose: () => void }) {
  if (!block) return null;
  if (block.kind === "agent") return <DeleteDialog agent={{ id: block.id, name: block.name } as AgentSummary} onClose={onClose} />;
  if (block.kind === "environment") return <EnvironmentDeleteFlow key={block.id} id={block.id} name={block.name} agentsWithAccess={block.agentsWithAccess} onClose={onClose} />;
  return <DeleteResourceDialog resource={{ id: block.id, name: block.name } as ResourceSummary} onClose={onClose} />;
}
