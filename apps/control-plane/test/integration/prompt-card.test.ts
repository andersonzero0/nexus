import type { IntegrationDetail, PromptPreview, RunPromptRecord, ToolCallResponse } from "@nexus/contracts";
import { RESOURCE_DESCRIPTIONS } from "@nexus/contracts";
import { estimateTokens } from "@nexus/domain";
import { seedRunningDesktopEnvironment, startTestMcpServer, type TestApiClient, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../helpers/app-harness.js";
import { claimAndStartStep, createAgent, loggedInClient, scriptedProvider, submit } from "../helpers/scenario.js";

/** V-P3: the card says what each resource is for (FR-022–FR-029). */
let h: Harness;
let c: TestApiClient;
let server: TestMcpServer;
let provider: Awaited<ReturnType<typeof scriptedProvider>>;
const INSTRUCTIONS = "Manages invoices and customers.";

beforeAll(async () => {
  server = await startTestMcpServer({ instructions: INSTRUCTIONS });
  h = await startHarness({ NEXUS_DEV_SCRIPTED_PROVIDER: "1" }, { redis: true });
  c = await loggedInClient(h);
  provider = await scriptedProvider(c);
}, 180_000);
afterAll(async () => {
  await (server as TestMcpServer | undefined)?.close();
  await (h as Harness | undefined)?.stop();
});

const problem = (r: { body: unknown }): { code: string; context?: Record<string, unknown> } => r.body as { code: string; context?: Record<string, unknown> };
const preview = async (agentId: string): Promise<PromptPreview> => (await c.post<PromptPreview>(`/agents/${agentId}/prompt/preview`, {})).body;
const cardOf = (p: PromptPreview): string => p.layers.find((l) => l.kind === "card")?.text ?? "";

describe("the resource card (V-P3)", () => {
  it("lists a desktop, a host folder and an integration with one line each, the owner's note and the server's own words", async () => {
    const owner = (await h.sql.query<Record<string, unknown>>("SELECT id FROM nexus.local_users LIMIT 1")).rows[0]?.["id"] as string;
    const env = await seedRunningDesktopEnvironment(h.sql, { name: "Main" });
    const integ = (await c.post<IntegrationDetail>("/integrations", { name: "Billing", kind: "mcp_streamable_http", url: server.url })).body;
    expect(integ.selfDescription).toMatchObject({ serverInstructions: INSTRUCTIONS, derivedLine: INSTRUCTIONS, useServerDescription: true });
    expect(integ.selfDescription?.describedAt).not.toBeNull();
    const toolIds = integ.tools.map((t) => t.id);
    expect(toolIds.length).toBeGreaterThan(0);
    // a host folder is a stand-alone resource: seed it as the host module would
    const folderId = crypto.randomUUID();
    await h.sql.query<Record<string, unknown>>(`INSERT INTO nexus.resources (id, owner_id, type, origin_kind, name, status, exclusive, capabilities, config) VALUES ($1,$2,'host_filesystem','host','Docs','available',false,'["host_fs.read"]'::jsonb,'{}'::jsonb)`, [folderId, owner]);
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now", "desktop.screenshot", "host_fs.read", `mcp.${integ.id}.echo`] });
    await c.post("/grants", { agentId: agent.id, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view"] });
    await c.post("/grants", { agentId: agent.id, targetKind: "resource", resourceId: folderId, capabilities: ["host_fs.read"] });
    await c.post("/grants", { agentId: agent.id, targetKind: "tool", toolId: integ.tools.find((t) => t.name === "echo")?.id, capabilities: ["mcp.invoke"] });
    // the integration's own resource is in scope once the agent holds a grant on one of its tools
    const resRow = (await h.sql.query<Record<string, unknown>>("SELECT id FROM nexus.resources WHERE origin_kind = 'integration' AND origin_id = $1", [integ.id])).rows[0]?.["id"] as string;
    await h.sql.query<Record<string, unknown>>(`INSERT INTO nexus.permission_grants (id, owner_id, agent_id, target_kind, resource_id, capabilities, restrictions) VALUES (gen_random_uuid(), $1, $2, 'resource', $3, '["mcp.invoke"]'::jsonb, '{}'::jsonb)`, [owner, agent.id, resRow]);

    const card = cardOf(await preview(agent.id));
    expect(card.startsWith("Where you work. The owner refers to these by the names below.")).toBe(true);
    expect(card).toContain('Machine "Main":');
    expect(card).toContain(`- "${env.desktop.name}" (desktop): ${RESOURCE_DESCRIPTIONS.desktop.line}.`);
    expect(card).toContain(`- "Docs" (host folder): ${RESOURCE_DESCRIPTIONS.host_filesystem.line}.`);
    expect(card).toContain(`- "Billing" (integration): server says: "${INSTRUCTIONS}"`);
    expect(card).toMatch(/Main tools: [a-z_, ]+\./);
    expect(card).not.toMatch(/inputSchema|"type":\s*"object"|properties/);

    // the owner's notes appear on their lines and are audited without their text
    expect((await c.patch(`/integrations/${integ.id}`, { usageNote: "use for invoices only" })).status).toBe(200);
    expect((await c.patch(`/resources/${folderId}`, { usageNote: "the team's shared documents" })).status).toBe(200);
    const withNotes = cardOf(await preview(agent.id));
    expect(withNotes).toContain('Owner note: use for invoices only');
    expect(withNotes).toContain(`- "Docs" (host folder): ${RESOURCE_DESCRIPTIONS.host_filesystem.line}. Owner note: the team's shared documents`);
    const audit = (await h.sql.query<Record<string, unknown>>("SELECT details FROM nexus.audit_records WHERE action = 'resource.usage_note_changed'")).rows;
    expect(audit.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(audit)).not.toContain("invoices only");

    // the switch: generic line + note, audited
    expect((await c.patch(`/integrations/${integ.id}`, { useServerDescription: false })).status).toBe(200);
    const off = cardOf(await preview(agent.id));
    expect(off).toContain(`- "Billing" (integration): ${RESOURCE_DESCRIPTIONS.mcp_server.line}. Owner note: use for invoices only`);
    expect(off).not.toContain("server says");
    expect((await h.sql.query<Record<string, unknown>>("SELECT count(*)::int AS n FROM nexus.audit_records WHERE action = 'integration.description_switched'")).rows[0]?.["n"]).toBe(1);
    expect((await c.get<IntegrationDetail>(`/integrations/${integ.id}`)).body.selfDescription).toMatchObject({ useServerDescription: false });
  });

  it("a note over 200 characters is refused with NOTE_TOO_LONG {max: 200}", async () => {
    const r = await c.patch<{ code: string }>(`/integrations/${(await c.get<Array<{ id: string }>>("/integrations")).body[0]?.id ?? ""}`, { usageNote: "x".repeat(201) });
    expect(r.status).toBe(422);
    expect(problem(r).code).toBe("NOTE_TOO_LONG");
    expect(problem(r).context).toEqual({ max: 200 });
    const res = (await c.get<Array<{ id: string; type: string }>>("/resources")).body.find((x) => x.type === "desktop");
    const r2 = await c.patch(`/resources/${res?.id ?? ""}`, { usageNote: "y".repeat(201) });
    expect(r2.status).toBe(422);
    expect(problem(r2).code).toBe("NOTE_TOO_LONG");
  });

  it("no resources → no card; an agent without access keeps its instructions exactly", async () => {
    const lonely = await createAgent(c, provider, { toolKeys: ["clock.now"], instructions: "just me" });
    const p = await preview(lonely.id);
    expect(p.layers.map((l) => l.kind)).toEqual(["base", "context", "instructions"]);
  });

  it("40 resources: the card shrinks to ≤ 400 tokens, says how many are not listed, and offers resources.list", async () => {
    const owner = (await h.sql.query<Record<string, unknown>>("SELECT id FROM nexus.local_users LIMIT 1")).rows[0]?.["id"] as string;
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now"] });
    for (let i = 0; i < 40; i++) {
      const id = crypto.randomUUID();
      await h.sql.query<Record<string, unknown>>(`INSERT INTO nexus.resources (id, owner_id, type, origin_kind, name, status, exclusive, capabilities, config) VALUES ($1,$2,'host_filesystem','host',$3,'available',false,'["host_fs.read"]'::jsonb,'{}'::jsonb)`, [id, owner, `Folder ${String(i).padStart(2, "0")}`]);
      await h.sql.query<Record<string, unknown>>(`INSERT INTO nexus.permission_grants (id, owner_id, agent_id, target_kind, resource_id, capabilities, restrictions) VALUES (gen_random_uuid(), $1, $2, 'resource', $3, '["host_fs.read"]'::jsonb, '{}'::jsonb)`, [owner, agent.id, id]);
    }
    const p = await preview(agent.id);
    const layer = p.layers.find((l) => l.kind === "card");
    expect(layer?.tokens).toBeLessThanOrEqual(400);
    expect(estimateTokens(layer?.text ?? "")).toBeLessThanOrEqual(400);
    expect(layer?.text).toMatch(/\(\d+ more resources are not listed\. Call resources\.list to see them\.\)$/);
    expect(p.reductions.some((r) => r.startsWith("card_entries_dropped:"))).toBe(true);
    // a real run records resources.list in `aids`, and the call returns in-scope resources in card format (≤ 50)
    const id = await submit(c, agent.id, "go");
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const rec = (await c.get<RunPromptRecord>(`/executions/${id}/prompt`)).body;
    expect(rec.aids).toEqual(["resources.list"]);
    expect(bundle.tools.map((t) => t.key)).toContain("clock.now");
    const call = async (n: string, input: unknown): Promise<ToolCallResponse> => (await h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${n}`, stepId, toolCallId: n, toolKey: "resources.list", input }, bundle.executionToken)).body;
    const all = await call("1", {});
    expect(all.status).toBe("succeeded");
    const text = all.status === "succeeded" ? all.result.content.map((x) => (x.type === "text" ? x.text : "")).join("") : "";
    expect(text).toContain("Not on a machine:");
    expect(text).toContain('- "Folder 39" (host folder)');
    expect(text.match(/^- "/gm)?.length).toBe(40);
    const filtered = await call("2", { query: "folder 07" });
    expect(filtered.status === "succeeded" && filtered.result.content.map((x) => (x.type === "text" ? x.text : "")).join("")).toContain('"Folder 07"');
    expect((await call("3", { type: "desktop" })).status).toBe("succeeded");
  });

  it("a resource tool called with {resource: <name>} resolves case-insensitively among in-scope resources", async () => {
    const env = await seedRunningDesktopEnvironment(h.sql, { name: "Second" });
    const agent = await createAgent(c, provider, { toolKeys: ["clock.now", "desktop.screenshot"] });
    expect((await c.post("/grants", { agentId: agent.id, targetKind: "resource", resourceId: env.desktop.id, capabilities: ["desktop.view"] })).status).toBe(201);
    const id = await submit(c, agent.id, "go");
    const { bundle, stepId } = await claimAndStartStep(h, id);
    const shot = bundle.tools.find((t) => t.key === "desktop.screenshot");
    expect(JSON.stringify(shot?.inputSchema)).not.toContain("resourceId"); // the model sees the name parameter instead
    expect(JSON.stringify(shot?.inputSchema)).toContain("Name of the resource as listed in 'Where you work'");
    const r = (await h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:r1`, stepId, toolCallId: "r1", toolKey: "desktop.screenshot", input: { resource: ` ${env.desktop.name.toUpperCase()} ` } }, bundle.executionToken)).body;
    // the call reached resource resolution and the authorizer (an adapter failure is fine here; a scope failure is not)
    expect(r.status === "denied" ? r.reason : "").not.toMatch(/not in this execution's scope/);
    const miss = (await h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:r2`, stepId, toolCallId: "r2", toolKey: "desktop.screenshot", input: { resource: "No such machine" } }, bundle.executionToken)).body;
    expect(miss).toMatchObject({ status: "failed", error: { code: "RESOURCE_UNKNOWN" } }); // spec 004 US6: the answer lists the names it can use
  });
});
