import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import type { HostResource } from "@nexus/contracts";
import { useState } from "react";
import { ApiError } from "../../shared/api/client";
import { BackToWorkspace } from "../../shared/ui/back-to-workspace";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { FolderIcon, TerminalIcon } from "../../shared/ui/icons";
import { ErrorState, PageLayout, QueryState } from "../../shared/ui/states";
import { StatusMark } from "../../shared/ui/status-mark";
import { useToast } from "../../shared/ui/toast";
import { useEnableFolder, useEnableTerminal, useHostOverview, useRevokeHost } from "./api";
import { BRIDGE_LABEL, EMPTY_FOLDER, EMPTY_TERMINAL, agentsLabel, buildFolderBody, buildTerminalBody, describeAccess, describeCommand, folderServerErrors, terminalServerErrors, type FolderField, type FolderForm, type TerminalField, type TerminalForm } from "./model";

const FIELD = "nx-field p-2";
const ALERT = "border-l-4 border-[var(--nx-status-danger)] pl-2 text-[var(--nx-ink-1)]";

function FolderDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const enable = useEnableFolder();
  const [values, setValues] = useState<FolderForm>(EMPTY_FOLDER);
  const [errors, setErrors] = useState<Partial<Record<FolderField, string>>>({});
  const close = (): void => {
    setValues(EMPTY_FOLDER);
    setErrors({});
    enable.reset();
    onClose();
  };
  return (
    <Dialog open={open} title="Share a folder with agents" onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const r = buildFolderBody(values);
          if ("errors" in r) {
            setErrors(r.errors);
            return;
          }
          setErrors({});
          enable.mutate(r.body, { onSuccess: close, onError: (e) => { if (e instanceof ApiError) setErrors(folderServerErrors(e.issues)); } });
        }}
      >
        <TextField isRequired isInvalid={!!errors.name} name="name" value={values.name} onChange={(v) => { setValues({ ...values, name: v }); }}>
          <Label>Name</Label>
          <Input placeholder="e.g. Project notes" />
          <FieldError>{errors.name}</FieldError>
        </TextField>
        <TextField isRequired isInvalid={!!errors.path} name="path" value={values.path} onChange={(v) => { setValues({ ...values, path: v }); }}>
          <Label>Folder on this computer</Label>
          <Input placeholder="/home/you/notes or ~/notes" className="font-mono" />
          <FieldError>{errors.path}</FieldError>
        </TextField>
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1">What may agents do here?</legend>
          <label className="flex items-start gap-2">
            <input type="radio" name="mode" checked={values.mode === "ro"} onChange={() => { setValues({ ...values, mode: "ro" }); }} />
            <span><strong>Read only</strong> <span className="text-[var(--nx-ink-2)]">(recommended): look at files, change nothing.</span></span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="mode" checked={values.mode === "rw"} onChange={() => { setValues({ ...values, mode: "rw" }); }} />
            <span><strong>Read and write</strong> <span className="text-[var(--nx-ink-2)]">: create, change and delete files. Each write or delete asks you first by default.</span></span>
          </label>
        </fieldset>
        <p className="text-sm text-[var(--nx-ink-2)]">Only this folder is shared. Agents cannot reach anything outside it, not through <code>..</code> and not through shortcuts (links) that lead out of it.</p>
        {enable.isError && Object.keys(errors).length === 0 ? <ErrorState error={enable.error} title="Could not share this folder" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={enable.isPending}>Share folder</Button>
        </div>
      </form>
    </Dialog>
  );
}

function TerminalDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const enable = useEnableTerminal();
  const [values, setValues] = useState<TerminalForm>(EMPTY_TERMINAL);
  const [errors, setErrors] = useState<Partial<Record<TerminalField, string>>>({});
  const close = (): void => {
    setValues(EMPTY_TERMINAL);
    setErrors({});
    enable.reset();
    onClose();
  };
  return (
    <Dialog open={open} wide title="Allow a restricted terminal" onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const r = buildTerminalBody(values);
          if ("errors" in r) {
            setErrors(r.errors);
            return;
          }
          setErrors({});
          enable.mutate(r.body, { onSuccess: close, onError: (e) => { if (e instanceof ApiError) setErrors(terminalServerErrors(e.issues)); } });
        }}
      >
        <TextField isRequired isInvalid={!!errors.name} name="name" value={values.name} onChange={(v) => { setValues({ ...values, name: v }); }}>
          <Label>Name</Label>
          <Input placeholder="e.g. List project files" />
          <FieldError>{errors.name}</FieldError>
        </TextField>
        <label className="flex flex-col gap-1 text-sm">
          Commands agents may run (one per line)
          <textarea className={`${FIELD} min-h-24 font-mono`} value={values.commands} placeholder={"/usr/bin/ls\n/usr/bin/git :: status|log"} aria-invalid={!!errors.commands} onChange={(e) => { setValues({ ...values, commands: e.target.value }); }} />
          <span className="text-[var(--nx-ink-2)]">Give the full path of each program. To limit its arguments add <code>{" :: "}</code> and a pattern. No shell is used, so nothing else can be tacked on.</span>
          {errors.commands ? <span role="alert" className={ALERT}>{errors.commands}</span> : null}
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Folders they may run in (one per line)
          <textarea className={`${FIELD} min-h-16 font-mono`} value={values.cwds} placeholder="~/project" aria-invalid={!!errors.cwds} onChange={(e) => { setValues({ ...values, cwds: e.target.value }); }} />
          <span className="text-[var(--nx-ink-2)]">A command may run in one of these folders or in a folder inside it.</span>
          {errors.cwds ? <span role="alert" className={ALERT}>{errors.cwds}</span> : null}
        </label>
        <TextField isInvalid={!!errors.timeoutS} name="timeoutS" value={values.timeoutS} onChange={(v) => { setValues({ ...values, timeoutS: v }); }}>
          <Label>Stop a command after (seconds)</Label>
          <Input inputMode="numeric" className="max-w-32" />
          <FieldError>{errors.timeoutS}</FieldError>
        </TextField>
        <p className="text-sm text-[var(--nx-ink-2)]">Every command asks you first by default. Programs that can run other programs (a shell, <code>env</code>, <code>sudo</code>…) cannot be listed.</p>
        {enable.isError && Object.keys(errors).length === 0 ? <ErrorState error={enable.error} title="Could not enable the terminal" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={enable.isPending}>Allow terminal</Button>
        </div>
      </form>
    </Dialog>
  );
}

function RevokeDialog({ resource, onClose }: { resource: HostResource | null; onClose: () => void }) {
  const revoke = useRevokeHost();
  const toast = useToast();
  const close = (): void => {
    revoke.reset();
    onClose();
  };
  return (
    <Dialog open={resource !== null} title={`Stop sharing ${resource?.name ?? ""}?`} onClose={close}>
      <div className="flex flex-col gap-4">
        <p>
          Access ends <strong>immediately</strong>, including for tasks that are running right now. A command that is running is stopped.
          {resource && resource.agentCount > 0 ? ` ${agentsLabel(resource.agentCount)} today and will lose it.` : ""}
        </p>
        {revoke.isError ? <ErrorState error={revoke.error} title="Could not revoke access" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Keep sharing</Button>
          <Button
            variant="danger"
            isDisabled={revoke.isPending}
            onPress={() => {
              if (!resource) return;
              revoke.mutate(resource.id, {
                onSuccess: (r) => {
                  toast({ message: r.agentsLosingAccess.length > 0 ? `Stopped sharing ${resource.name}. ${r.agentsLosingAccess.map((a) => a.name).join(", ")} can no longer use it.` : `Stopped sharing ${resource.name}.` });
                  close();
                },
              });
            }}
          >
            Stop sharing
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function CapabilityCard({ r, onRevoke }: { r: HostResource; onRevoke: () => void }) {
  const [inspecting, setInspecting] = useState(false);
  const Icon = r.type === "host_filesystem" ? FolderIcon : TerminalIcon;
  const headingId = `host-${r.id}`;
  return (
    <li className="nx-card flex flex-col gap-2 p-4" data-testid="host-capability" aria-labelledby={headingId}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Icon />
          <div>
            <p id={headingId} className="font-medium">{r.name}</p>
            <p className="text-sm text-[var(--nx-ink-2)]">
              {r.type === "host_filesystem" ? "Folder" : "Terminal"} · {r.type === "host_filesystem" ? (r.config.mode === "ro" ? "read only" : "read and write") : `${String(r.config.allowedCommands.length)} ${r.config.allowedCommands.length === 1 ? "command" : "commands"}`} · {agentsLabel(r.agentCount)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusMark domain="resource" value={r.status} />
          <Button size="sm" variant="secondary" aria-expanded={inspecting} onPress={() => { setInspecting(!inspecting); }}>{inspecting ? "Hide details" : "Inspect"}</Button>
          <Button size="sm" variant="danger-soft" aria-label={`Stop sharing ${r.name}`} onPress={onRevoke}>Stop sharing</Button>
        </div>
      </div>
      {inspecting ? (
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]" data-testid="host-details">
          <dt className="text-[var(--nx-ink-2)]">What agents may do</dt>
          <dd>{describeAccess(r)}</dd>
          {r.type === "host_filesystem" ? (
            <>
              <dt className="text-[var(--nx-ink-2)]">Folder</dt>
              <dd className="break-all font-mono">{r.config.root}</dd>
            </>
          ) : (
            <>
              <dt className="text-[var(--nx-ink-2)]">Commands</dt>
              <dd className="font-mono">{r.config.allowedCommands.map((c) => (<span key={describeCommand(c)} className="block break-all">{describeCommand(c)}</span>))}</dd>
              <dt className="text-[var(--nx-ink-2)]">Folders</dt>
              <dd className="font-mono">{r.config.allowedCwds.map((d) => (<span key={d} className="block break-all">{d}</span>))}</dd>
              <dt className="text-[var(--nx-ink-2)]">Time limit</dt>
              <dd>{r.config.timeoutS} s per command</dd>
            </>
          )}
          <dt className="text-[var(--nx-ink-2)]">Capabilities</dt>
          <dd>{r.capabilities.join(", ")}</dd>
        </dl>
      ) : null}
    </li>
  );
}

/** Nothing on this computer is open to agents until it is enabled here (FR-031); every item is scoped and can be closed at once (FR-033). */
export function HostAccessPage() {
  const overview = useHostOverview();
  const [dialog, setDialog] = useState<"folder" | "terminal" | null>(null);
  const [revoking, setRevoking] = useState<HostResource | null>(null);
  const actions = (
    <div className="flex flex-wrap gap-2">
      <Button onPress={() => { setDialog("folder"); }}>Share a folder</Button>
      <Button variant="secondary" onPress={() => { setDialog("terminal"); }}>Allow a terminal</Button>
      <BackToWorkspace />
    </div>
  );
  const status = overview.data ? BRIDGE_LABEL[overview.data.bridgeStatus] : undefined;
  return (
    <PageLayout title="Host access" description="Your own computer is closed to agents. Open only what you choose, such as one folder or a few approved commands, and close it again at any time." actions={actions}>
      {status ? (
        <p className="mb-4 flex flex-wrap items-center gap-2 text-sm" role="status" data-testid="bridge-status">
          <Chip tone={status.tone}>{status.label}</Chip>
        </p>
      ) : null}
      <QueryState
        query={overview}
        isEmpty={(o) => o.capabilities.length === 0}
        empty={{ title: "Nothing on this computer is shared with agents", description: "Agents work in their own isolated environments. Share a folder or a restricted terminal here only when an agent needs to reach your own files or tools.", action: actions }}
        loadingLabel="Loading host access…"
      >
        {(o) => (
          <ul className="flex flex-col gap-3" aria-label="Shared from this computer">
            {o.capabilities.map((r) => (<CapabilityCard key={r.id} r={r} onRevoke={() => { setRevoking(r); }} />))}
          </ul>
        )}
      </QueryState>
      <FolderDialog open={dialog === "folder"} onClose={() => { setDialog(null); }} />
      <TerminalDialog open={dialog === "terminal"} onClose={() => { setDialog(null); }} />
      <RevokeDialog resource={revoking} onClose={() => { setRevoking(null); }} />
    </PageLayout>
  );
}
