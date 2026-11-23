import { Button, FieldError, Input, Label, TextField } from "@heroui/react";
import type { Integration, IntegrationDetail, IntegrationTool } from "@nexus/contracts";
import { useState } from "react";
import { ApiError } from "../../shared/api/client";
import { BackToWorkspace } from "../../shared/ui/back-to-workspace";
import { Chip, Dialog } from "../../shared/ui/dialog";
import { PlugIcon } from "../../shared/ui/icons";
import { ErrorState, LoadingState, PageLayout, QueryState } from "../../shared/ui/states";
import { StatusMark } from "../../shared/ui/status-mark";
import { useToast } from "../../shared/ui/toast";
import { useAgents } from "../agents/api";
import { useGrantToolToAgent, useIntegration, useIntegrations, usePatchIntegration, useRefreshIntegration, useRegisterIntegration, useRemoveIntegration, useRevokeToolGrant, useSetToolApproval, useToggleTool } from "./api";
import { UsageNoteField } from "../resources/usage-note-field";
import { EMPTY_INTEGRATION, STATUS_HELP, agentsWithoutAccess, buildIntegrationBody, toolsLabel, type IntegrationField, type IntegrationForm } from "./model";

const FIELD = "nx-field p-2";
/** An integration status uses the same vocabulary as a resource status. */
const RESOURCE_VALUE: Record<Integration["status"], string> = { connected: "available", disconnected: "disconnected", unauthorized: "unauthorized", error: "unavailable" };

function RegisterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const register = useRegisterIntegration();
  const [values, setValues] = useState<IntegrationForm>(EMPTY_INTEGRATION);
  const [errors, setErrors] = useState<Partial<Record<IntegrationField, string>>>({});
  const close = (): void => {
    setValues(EMPTY_INTEGRATION);
    setErrors({});
    register.reset();
    onClose();
  };
  return (
    <Dialog open={open} title="Connect an MCP server" onClose={close}>
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const r = buildIntegrationBody(values);
          if ("errors" in r) {
            setErrors(r.errors);
            return;
          }
          setErrors({});
          register.mutate(r.body, {
            onSuccess: close,
            onError: (err) => {
              if (!(err instanceof ApiError)) return;
              const next: Partial<Record<IntegrationField, string>> = {};
              const name = err.issues.find((i) => i.path[0] === "name")?.message;
              const url = err.issues.find((i) => i.path[0] === "url")?.message;
              if (name) next.name = name;
              if (url) next.url = url;
              setErrors(next);
            },
          });
        }}
      >
        <TextField isRequired isInvalid={!!errors.name} name="name" value={values.name} onChange={(v) => { setValues({ ...values, name: v }); }}>
          <Label>Name</Label>
          <Input placeholder="e.g. Issue tracker" />
          <FieldError>{errors.name}</FieldError>
        </TextField>
        <TextField isRequired isInvalid={!!errors.url} name="url" value={values.url} onChange={(v) => { setValues({ ...values, url: v }); }}>
          <Label>Server address</Label>
          <Input placeholder="https://example.com/mcp" className="font-mono" />
          <FieldError>{errors.url}</FieldError>
        </TextField>
        <TextField name="authSecret" type="password" value={values.authSecret} onChange={(v) => { setValues({ ...values, authSecret: v }); }}>
          <Label>Access token (optional)</Label>
          <Input autoComplete="off" />
        </TextField>
        <p className="text-sm text-[var(--nx-ink-2)]">NEXUS lists the tools the server offers. None of them can be used by any agent until you give that agent access to that tool. The token is stored encrypted and is never shown again.</p>
        {register.isError && !errors.name && !errors.url ? <ErrorState error={register.error} title="Could not connect this server" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Cancel</Button>
          <Button type="submit" isDisabled={register.isPending}>Connect</Button>
        </div>
      </form>
    </Dialog>
  );
}

function ToolRow({ integrationId, tool }: { integrationId: string; tool: IntegrationTool }) {
  const agents = useAgents();
  const toggle = useToggleTool(integrationId);
  const approval = useSetToolApproval();
  const grant = useGrantToolToAgent();
  const revoke = useRevokeToolGrant();
  const [agentId, setAgentId] = useState("");
  const candidates = agentsWithoutAccess(agents.data ?? [], tool.grantedAgents);
  const busy = toggle.isPending || approval.isPending || grant.isPending || revoke.isPending;
  const failure = toggle.error ?? approval.error ?? grant.error ?? revoke.error;
  return (
    <li className="nx-card flex flex-col gap-2 p-3" data-testid="mcp-tool">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{tool.name}</p>
          <p className="break-words text-sm text-[var(--nx-ink-2)]">{tool.description || "No description."}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={tool.enabled} disabled={busy} aria-label={`Enable ${tool.name}`} onChange={(e) => { toggle.mutate({ toolId: tool.id, enabled: e.target.checked }); }} />
            Enabled
          </label>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={tool.requiresApproval} disabled={busy} aria-label={`Ask me before ${tool.name} runs`} onChange={(e) => { approval.mutate({ toolId: tool.id, ask: e.target.checked }); }} />
            Ask me first
          </label>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="mcp-tool-access">
        {tool.grantedAgents.length === 0 ? <Chip>Not granted to any agent</Chip> : null}
        {tool.grantedAgents.map((a) => (
          <span key={a.grantId} className="inline-flex items-center gap-1">
            <Chip tone="success">{a.name}</Chip>
            <Button size="sm" variant="danger-soft" aria-label={`Remove ${a.name}'s access to ${tool.name}`} isDisabled={busy} onPress={() => { revoke.mutate(a.grantId); }}>Remove</Button>
          </span>
        ))}
        {candidates.length > 0 ? (
          <span className="inline-flex items-center gap-1">
            <select className={FIELD} aria-label={`Give an agent access to ${tool.name}`} value={agentId} onChange={(e) => { setAgentId(e.target.value); }}>
              <option value="">Give an agent access…</option>
              {candidates.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
            </select>
            <Button size="sm" variant="secondary" isDisabled={!agentId || busy} onPress={() => { grant.mutate({ agentId, toolId: tool.id, toolKey: tool.key }, { onSuccess: () => { setAgentId(""); } }); }}>Give access</Button>
          </span>
        ) : null}
      </div>
      {failure ? <ErrorState error={failure} title="Could not change this tool" /> : null}
    </li>
  );
}

/** What the server says about itself, marked as such, with the switch that decides whether agents are told (spec 004, FR-025/026). */
export function SelfDescription({ detail }: { detail: IntegrationDetail }) {
  const patch = usePatchIntegration(detail.id);
  const s = detail.selfDescription ?? { serverInstructions: null, derivedLine: null, useServerDescription: true, describedAt: null };
  return (
    <section aria-label="What the server says about itself" className="nx-card flex flex-col gap-2 p-3" data-testid="self-description">
      <h3 className="font-medium">From the server</h3>
      {s.derivedLine ? (
        <p className="text-sm" data-testid="derived-line">“{s.derivedLine}” <span className="text-[var(--nx-ink-2)]">(summary of what the server says; the server's own words, not yours)</span></p>
      ) : (
        <p className="text-sm text-[var(--nx-ink-2)]" data-testid="no-description">The server did not describe itself. Agents are told it is an external service you connected.</p>
      )}
      {s.serverInstructions ? (
        <details className="text-sm"><summary className="cursor-pointer">Full text from the server</summary><p className="mt-1 whitespace-pre-wrap break-words" data-testid="server-instructions">{s.serverInstructions}</p></details>
      ) : null}
      {s.describedAt ? <p className="text-xs text-[var(--nx-ink-2)]">Read {new Date(s.describedAt).toLocaleString()}</p> : null}
      <label className="flex items-start gap-3">
        <input type="checkbox" role="switch" className="mt-1" checked={s.useServerDescription} disabled={patch.isPending} onChange={(e) => { patch.mutate({ useServerDescription: e.target.checked }); }} />
        <span>
          <span className="font-medium">Use the server's description</span>
          <span className="block text-sm text-[var(--nx-ink-2)]">Agents read the line above next to this integration. Off: they get only a generic line and your note.</span>
        </span>
      </label>
      {patch.isError ? <ErrorState error={patch.error} title="Could not change it" /> : null}
      <UsageNoteField value={detail.usageNote ?? null} isSaving={patch.isPending} error={patch.error} onSave={(note) => { patch.mutate({ usageNote: note }); }} />
    </section>
  );
}

function DetailView({ id }: { id: string }) {
  const detail = useIntegration(id);
  const refresh = useRefreshIntegration();
  return (
    <QueryState query={detail} empty={{ title: "Nothing here" }} loadingLabel="Loading the tools…">
      {(d: IntegrationDetail) => (
        <div className="flex flex-col gap-3">
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <StatusMark domain="resource" value={RESOURCE_VALUE[d.status]} />
            <span className="text-[var(--nx-ink-2)]">{STATUS_HELP[d.status]}</span>
            {d.statusReason ? <span className="text-[var(--nx-ink-2)]">({d.statusReason})</span> : null}
          </p>
          <p className="break-all font-mono text-sm text-[var(--nx-ink-2)]">{d.url}</p>
          <SelfDescription detail={d} />
          <div>
            <Button size="sm" variant="secondary" isDisabled={refresh.isPending} onPress={() => { refresh.mutate(id); }}>Refresh the tool list</Button>
          </div>
          {refresh.isError ? <ErrorState error={refresh.error} title="Could not refresh" /> : null}
          {d.tools.length === 0 ? (
            <p className="text-sm text-[var(--nx-ink-2)]" data-testid="no-tools">No tools yet. Once the server is reachable, refresh the list.</p>
          ) : (
            <ul className="flex flex-col gap-2" aria-label={`Tools of ${d.name}`}>{d.tools.map((t) => (<ToolRow key={t.id} integrationId={id} tool={t} />))}</ul>
          )}
        </div>
      )}
    </QueryState>
  );
}

function RemoveDialog({ integration, onClose }: { integration: Integration | null; onClose: () => void }) {
  const remove = useRemoveIntegration();
  const toast = useToast();
  const close = (): void => {
    remove.reset();
    onClose();
  };
  return (
    <Dialog open={integration !== null} title={`Remove ${integration?.name ?? ""}?`} onClose={close}>
      <div className="flex flex-col gap-4">
        <p>Every agent loses access to this server's tools <strong>immediately</strong>, including tasks that are running now. The tools and their access settings are deleted.</p>
        {remove.isError ? <ErrorState error={remove.error} title="Could not remove it" /> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onPress={close}>Keep it</Button>
          <Button
            variant="danger"
            isDisabled={remove.isPending}
            onPress={() => {
              if (!integration) return;
              remove.mutate(integration.id, {
                onSuccess: (r) => {
                  toast({ message: r.agentsLosingAccess.length > 0 ? `Removed ${integration.name}. ${r.agentsLosingAccess.map((a) => a.name).join(", ")} can no longer use its tools.` : `Removed ${integration.name}.` });
                  close();
                },
              });
            }}
          >
            Remove
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** MCP servers the user connected (US9). Their tools start ungranted; access is given per agent and per tool. */
export function IntegrationsPage() {
  const integrations = useIntegrations();
  const [registering, setRegistering] = useState(false);
  const [open, setOpen] = useState<Integration | null>(null);
  const [removing, setRemoving] = useState<Integration | null>(null);
  const add = <Button onPress={() => { setRegistering(true); }}>Connect a server</Button>;
  return (
    <PageLayout title="Integrations" description="Connect MCP servers so agents can use their tools. Nothing a server offers can be used until you give a specific agent access to that specific tool." actions={<div className="flex flex-wrap gap-2">{add}<BackToWorkspace /></div>}>
      <QueryState
        query={integrations}
        isEmpty={(items) => items.length === 0}
        empty={{ title: "No integrations yet", description: "Connect an MCP server to see the tools it offers.", action: add }}
        loadingLabel="Loading integrations…"
      >
        {(items) => (
          <ul className="flex flex-col gap-3" aria-label="Integrations">
            {items.map((i) => (
              <li key={i.id} className="nx-card flex flex-wrap items-center justify-between gap-3 p-4" data-testid="integration-row">
                <div className="flex items-center gap-3">
                  <PlugIcon />
                  <div>
                    <p className="font-medium">{i.name}</p>
                    <p className="break-all font-mono text-sm text-[var(--nx-ink-2)]">{i.url}</p>
                    <p className="text-sm text-[var(--nx-ink-2)]">{toolsLabel(i)}{i.hasAuth ? " · uses an access token" : ""}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <StatusMark domain="resource" value={RESOURCE_VALUE[i.status]} />
                  <Button size="sm" variant="secondary" aria-label={`Tools of ${i.name}`} onPress={() => { setOpen(i); }}>Tools</Button>
                  <Button size="sm" variant="danger-soft" aria-label={`Remove ${i.name}`} onPress={() => { setRemoving(i); }}>Remove</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </QueryState>
      <RegisterDialog open={registering} onClose={() => { setRegistering(false); }} />
      <Dialog open={open !== null} wide title={open ? `${open.name}: tools` : ""} onClose={() => { setOpen(null); }}>
        {open ? <DetailView id={open.id} /> : <LoadingState />}
        <div className="mt-4 flex justify-end"><Button variant="secondary" onPress={() => { setOpen(null); }}>Close</Button></div>
      </Dialog>
      <RemoveDialog integration={removing} onClose={() => { setRemoving(null); }} />
    </PageLayout>
  );
}
