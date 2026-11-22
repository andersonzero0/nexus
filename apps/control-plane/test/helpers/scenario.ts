import type { Agent, ClaimBundle, ProviderCredential } from "@nexus/contracts";
import type { TestApiClient } from "@nexus/testkit";
import type { Harness } from "./app-harness.js";

export const PASSPHRASE = "correct horse battery staple";

/** First-run setup + login; returns a client holding the session cookie. */
export async function loggedInClient(h: Harness): Promise<TestApiClient> {
  const c = h.client();
  const r = await c.post("/auth/setup", { passphrase: PASSPHRASE });
  if (r.status !== 204) throw new Error(`setup failed: ${String(r.status)} ${r.text}`);
  return c;
}

export async function scriptedProvider(c: TestApiClient, label = "scripted"): Promise<ProviderCredential> {
  const r = await c.post<ProviderCredential>("/providers", { kind: "scripted", label });
  if (r.status !== 201) throw new Error(`provider failed: ${String(r.status)} ${r.text}`);
  return r.body;
}

export async function createAgent(
  c: TestApiClient,
  provider: ProviderCredential,
  over: Record<string, unknown> = {},
): Promise<Agent> {
  const r = await c.post<Agent>("/agents", {
    name: `agent-${Math.random().toString(36).slice(2, 8)}`,
    instructions: "You are a test agent.",
    providerCredentialId: provider.id,
    modelId: "scripted-1",
    toolKeys: ["clock.now", "calculator.evaluate"],
    ...over,
  });
  if (r.status !== 201) throw new Error(`agent failed: ${String(r.status)} ${r.text}`);
  return r.body;
}

export async function submit(c: TestApiClient, agentId: string, task = "do the thing"): Promise<string> {
  const r = await c.post<{ executionId: string }>(`/agents/${agentId}/executions`, { task });
  if (r.status !== 202) throw new Error(`submit failed: ${String(r.status)} ${r.text}`);
  return r.body.executionId;
}

/** Plays the agent runtime's first moves: claim → start step. */
export async function claimAndStartStep(h: Harness, executionId: string, runnerId = "runner-test"): Promise<{ bundle: ClaimBundle; stepId: string }> {
  const claim = await h.internal<ClaimBundle>("POST", `/executions/${executionId}/claim`, { runnerId, jobKind: "start" }, h.runtimeToken);
  if (claim.status !== 200) throw new Error(`claim failed: ${String(claim.status)} ${JSON.stringify(claim.body)}`);
  const step = await h.internal<{ stepId: string }>("POST", `/executions/${executionId}/steps`, { index: 0, modelId: "scripted-1" }, claim.body.executionToken);
  if (step.status !== 200) throw new Error(`step failed: ${String(step.status)} ${JSON.stringify(step.body)}`);
  return { bundle: claim.body, stepId: step.body.stepId };
}

/**
 * A queued conversation turn turned into a `handoff` turn (spec 003, R17) without going through the handoff service, for tests of the
 * rules that hold for every handoff turn: no tool manifest, every gateway call denied. Returns the execution id.
 */
export async function seedHandoffTurn(h: Harness, c: TestApiClient, agentId: string): Promise<string> {
  const r = await c.post<{ turn: { id: string } }>(`/agents/${agentId}/conversations`, { text: "script:chat-basic seed", clientMessageId: crypto.randomUUID() });
  if (r.status !== 201) throw new Error(`conversation failed: ${String(r.status)} ${r.text}`);
  await h.sql.query("UPDATE nexus.executions SET turn_kind = 'handoff' WHERE id = $1", [r.body.turn.id]);
  return r.body.turn.id;
}
