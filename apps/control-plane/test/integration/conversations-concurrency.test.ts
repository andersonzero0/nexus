import { createConversation, sendMessageRaw, waitForIdle } from "@nexus/testkit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startConversationHarness, type ConversationHarness } from "../helpers/conversation-harness.js";

let t: ConversationHarness;
beforeAll(async () => {
  t = await startConversationHarness();
}, 240_000);
afterAll(async () => {
  await (t as ConversationHarness | undefined)?.stop();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe("concurrent clients on one conversation (SC-002, FR-011)", () => {
  it("20 runs of two clients sending while turns work: one turn at a time, every message delivered exactly once and in acceptance order", async () => {
    const agent = await t.agent();
    const maxActive: number[] = [];
    for (let run = 0; run < 20; run++) {
      const conv = await createConversation(t.c, agent.id, `script:chat-multistep run ${String(run)}`);
      const clientB = t.h.client();
      await clientB.post("/auth/login", { passphrase: "correct horse battery staple" });
      const ids = new Map<string, string>(); // text -> clientMessageId (retries reuse it)
      const send = async (c: typeof t.c, who: string, n: number): Promise<void> => {
        for (let i = 0; i < n; i++) {
          const text = `${who}${String(i)} r${String(run)}`;
          const id = crypto.randomUUID();
          ids.set(text, id);
          const r = await sendMessageRaw(c, conv.conversation.id, text, id);
          expect(r.status, `${text}: ${r.text}`).toBe(202);
          if (i % 2 === 0) expect((await sendMessageRaw(c, conv.conversation.id, text, id)).body).toEqual(r.body); // a retried request is deduplicated
          await sleep(10 + ((i * 7) % 30));
        }
      };
      const sampler = (async () => {
        let max = 0;
        for (let i = 0; i < 40; i++) {
          const n = Number((await t.h.sql.query<{ n: string }>("SELECT count(*) AS n FROM nexus.executions WHERE conversation_id = $1 AND state NOT IN ('completed','failed','cancelled','interrupted')", [conv.conversation.id])).rows[0]?.n ?? 0);
          max = Math.max(max, n);
          await sleep(25);
        }
        maxActive.push(max);
      })();
      await Promise.all([send(t.c, "A", 4), send(clientB, "B", 4), sampler]);
      await waitForIdle(t.c, conv.conversation.id, 60_000);

      const msgs = (await t.h.sql.query<{ ordinal: number; text: string; status: string; turn_id: string | null; delivered_step_index: number | null }>(
        "SELECT ordinal, text, status, turn_id, delivered_step_index FROM nexus.conversation_messages WHERE conversation_id = $1 ORDER BY ordinal", [conv.conversation.id])).rows;
      expect(msgs).toHaveLength(9); // the first message + 4 + 4, retries not counted
      expect(msgs.every((m) => m.status === "delivered")).toBe(true);
      // every message text appears exactly once across the transcripts of all turns, and in ordinal order
      const transcript = (await t.h.sql.query<{ text: string }>(
        `SELECT c->>'text' AS text FROM nexus.transcript_entries te JOIN nexus.executions e ON e.id = te.execution_id,
         jsonb_array_elements(te.content) c WHERE e.conversation_id = $1 AND te.role = 'user' ORDER BY e.turn_number, te.version`, [conv.conversation.id])).rows.map((r) => r.text);
      expect(transcript).toEqual(msgs.map((m) => m.text));
      expect(new Set(msgs.map((m) => m.ordinal)).size).toBe(9);
    }
    expect(Math.max(...maxActive)).toBeLessThanOrEqual(1);
  }, 600_000);
});
