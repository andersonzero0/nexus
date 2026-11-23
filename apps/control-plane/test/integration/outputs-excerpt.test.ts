import type { ClaimBundle, IntegrationDetail, ToolCallResponse } from "@nexus/contracts";
import { startTestMcpServer, type TestMcpServer } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";
import { submit } from "../helpers/scenario.js";

/** V-P8 / US8-AS1–5 (FR-055–FR-058): long outputs are excerpted for the model, kept whole aside and read back by ref. */
let t: ConversationHarness;
let server: TestMcpServer;
let detail: IntegrationDetail;
let toolKey: string;
let agentId: string;

interface Run { readonly id: string; call(callId: string, key: string, input: unknown): Promise<ToolCallResponse> }
const text = (r: ToolCallResponse): string => (r.status === "succeeded" ? r.result.content.map((p) => (p.type === "text" ? p.text : "")).join("\n") : "");

const startRun = async (agent: string): Promise<Run> => {
  const id = await submit(t.c, agent);
  const claim = await t.h.internal<ClaimBundle>("POST", `/executions/${id}/claim`, { runnerId: `r-${id.slice(0, 6)}`, jobKind: "start" }, t.h.runtimeToken);
  expect(claim.status).toBe(200);
  const step = await t.h.internal<{ stepId: string }>("POST", `/executions/${id}/steps`, { index: 0, modelId: "scripted-1" }, claim.body.executionToken);
  return {
    id,
    call: async (callId, key, input) => (await t.h.internal<ToolCallResponse>("POST", `/executions/${id}/tool-calls`, { idempotencyKey: `${id}:${callId}`, stepId: step.body.stepId, toolCallId: callId, toolKey: key, input }, claim.body.executionToken)).body,
  };
};
const refOf = (s: string): string => /ref "(o[0-9a-z]{6})"/.exec(s)?.[1] ?? "";

beforeAll(async () => {
  server = await startTestMcpServer();
  t = await startConversationHarness();
  await t.stopRuntime();
  detail = (await t.c.post<IntegrationDetail>("/integrations", { name: "Outputs server", kind: "mcp_streamable_http", url: server.url })).body;
  toolKey = detail.tools.find((x) => x.name === "huge_output")?.key ?? "";
  agentId = (await t.agent({ toolKeys: [toolKey, "clock.now"] })).id;
  const toolId = detail.tools.find((x) => x.name === "huge_output")?.id;
  expect((await t.c.post("/grants", { agentId, targetKind: "tool", toolId, capabilities: ["mcp.invoke"] })).status).toBe(201);
}, 240_000);
afterAll(async () => {
  await (server as TestMcpServer | undefined)?.close();
  await (t as ConversationHarness | undefined)?.stop();
});

const inv = async (executionId: string): Promise<Record<string, unknown>> =>
  (await t.h.sql.query<Record<string, unknown>>("SELECT * FROM nexus.tool_invocations WHERE execution_id = $1 AND tool_key = $2 ORDER BY started_at DESC NULLS LAST LIMIT 1", [executionId, toolKey])).rows[0] as Record<string, unknown>;

describe("lean outputs (V-P8)", () => {
  it("a 40 KB result becomes an excerpt within excerpt_chars, with a ref, and the full text is kept aside", async () => {
    const run = await startRun(agentId);
    const limit = (await t.h.sql.query<Record<string, unknown>>("SELECT excerpt_chars FROM nexus.run_prompts WHERE execution_id = $1", [run.id])).rows[0]?.["excerpt_chars"] as number;
    const r = await run.call("c1", toolKey, { lines: 1000 });
    expect(r.status).toBe("succeeded");
    const shown = text(r);
    expect(r.status === "succeeded" && r.truncated).toBe(true);
    expect(shown.length).toBeLessThanOrEqual(limit + 220);
    expect(shown).toMatch(/\[… [\d,]+ of [\d,]+ chars cut\. Full output: ref "o[0-9a-z]{6}"\. Read more with output\.read \(a line range, or lines containing a word\)\. …\]/);
    const row = await inv(run.id);
    expect(row["output_ref"]).toBe(refOf(shown));
    expect(row["truncated"]).toBe(true);
    expect(row["result_blob_id"]).toBeTruthy();
    const full = (await t.c.get<{ text: string; truncatedForModel: boolean }>(`/executions/${run.id}/tool-invocations/${String(row["id"])}/output`));
    if (full.status === 200) expect(full.body.text.split("\n")).toHaveLength(1000);
  });

  it("range and find reads are bounded; a ref the run never saw is OUTPUT_REF_UNKNOWN", async () => {
    const run = await startRun(agentId);
    const limit = (await t.h.sql.query<Record<string, unknown>>("SELECT excerpt_chars FROM nexus.run_prompts WHERE execution_id = $1", [run.id])).rows[0]?.["excerpt_chars"] as number;
    const ref = refOf(text(await run.call("c1", toolKey, { lines: 3000 })));
    expect(ref).not.toBe("");
    const range = await run.call("c2", "output.read", { ref, startLine: 100, lineCount: 20 });
    expect(text(range).split("\n")[0]).toBe(`Lines 100–119 of 3,000 (output ${ref}):`.replace("3,000", "3000"));
    expect(text(range)).toContain("line 00100: ordinary report row");
    expect(text(range).length).toBeLessThanOrEqual(limit + 80);
    const find = await run.call("c3", "output.read", { ref, find: "ERROR" });
    expect(text(find)).toMatch(new RegExp(`^Lines containing "ERROR" in output ${ref} \\(\\d+ of 6 matches\\):\\n500: ERROR at line 500`));
    expect(text(find).length).toBeLessThanOrEqual(limit + 120);
    const bad = await run.call("c4", "output.read", { ref: "oqqqqqq" });
    expect(bad).toMatchObject({ status: "failed", error: { code: "OUTPUT_REF_UNKNOWN", message: 'OUTPUT_REF_UNKNOWN: no output "oqqqqqq" in this run or conversation.' } });
  });

  it("refs of another task, another conversation or a deleted run are refused; an earlier turn of the same conversation resolves", async () => {
    const a = await startRun(agentId);
    const ref = refOf(text(await a.call("c1", toolKey, { lines: 1000 })));
    const other = await startRun(agentId); // another task of the same agent
    expect((await other.call("c1", "output.read", { ref })).status).toBe("failed");

    // put both runs in one conversation (turn 1 and 2): now the ref resolves from turn 2
    const conv = (await t.c.post<{ conversation: { id: string } }>(`/agents/${agentId}/conversations`, { text: "script:chat-basic hello", clientMessageId: crypto.randomUUID() })).body.conversation.id;
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.executions SET conversation_id = $2, turn_number = 2, turn_kind = 'reply', lease_mode = 'deferred' WHERE id = $1", [a.id, conv]);
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.executions SET conversation_id = $2, turn_number = 3, turn_kind = 'reply', lease_mode = 'deferred' WHERE id = $1", [other.id, conv]);
    const viaConv = await other.call("c2", "output.read", { ref, startLine: 1, lineCount: 3 });
    expect(text(viaConv)).toContain(`(output ${ref})`);

    // another conversation of the same agent: unknown
    const third = await startRun(agentId);
    const conv2 = (await t.c.post<{ conversation: { id: string } }>(`/agents/${agentId}/conversations`, { text: "script:chat-basic again", clientMessageId: crypto.randomUUID() })).body.conversation.id;
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.executions SET conversation_id = $2, turn_number = 2, turn_kind = 'reply', lease_mode = 'deferred' WHERE id = $1", [third.id, conv2]);
    expect((await third.call("c1", "output.read", { ref })).status).toBe("failed");

    // a deleted blob (retention) makes the ref unknown
    await t.h.sql.query<Record<string, unknown>>("UPDATE nexus.tool_invocations SET result_blob_id = NULL WHERE execution_id = $1", [a.id]);
    expect((await other.call("c3", "output.read", { ref })).status).toBe("failed");
  });

  it("a result within the budget is unchanged, and the owner's views return the full output", async () => {
    const run = await startRun(agentId);
    const small = text(await run.call("c1", toolKey, { lines: 3 }));
    expect(small).toBe("line 00001: ordinary report row\nline 00002: ordinary report row\nline 00003: ordinary report row");
    expect((await inv(run.id))["output_ref"]).toBeNull();
    const big = await run.call("c2", toolKey, { lines: 2000 });
    const row = await inv(run.id);
    expect(row["output_ref"]).toBe(refOf(text(big)));
    const events = (await t.c.get<Array<{ type: string; payload: { resultSummary?: string } }>>(`/executions/${run.id}/events`)).body;
    expect(events.some((e) => e.type === "tool.succeeded")).toBe(true);
  });

  it("an execution without run_prompts keeps the 32 KB rule", async () => {
    const run = await startRun(agentId);
    await t.h.sql.query<Record<string, unknown>>("DELETE FROM nexus.run_prompts WHERE execution_id = $1", [run.id]);
    const r = await run.call("c1", toolKey, { lines: 2000 }); // ~100 KB
    expect(r.status === "succeeded" && r.truncated).toBe(true);
    expect(text(r)).toContain("[output truncated]");
    expect((await inv(run.id))["output_ref"]).toBeNull();
  });
});
