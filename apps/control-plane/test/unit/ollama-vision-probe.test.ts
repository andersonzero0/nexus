import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { OpenAiCompatibleVerifier } from "../../src/modules/providers/verifiers/openai-compatible.verifier.js";

const CAPS: Record<string, string[]> = { "gemma4:e2b": ["completion", "vision", "tools"], "qwen3.5:9b": ["completion", "vision", "tools", "thinking"], "qwen2.5:3b": ["completion", "tools"] };
let server: Server;
let base: string;
let isOllama = true;

beforeAll(async () => {
  server = createServer((req, res) => {
    const send = (code: number, body: unknown): void => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.url === "/v1/models") { send(200, { data: Object.keys(CAPS).map((id) => ({ id })) }); return; }
    if (!isOllama) { send(404, {}); return; }
    if (req.url === "/api/version") { send(200, { version: "0.1" }); return; }
    if (req.url === "/api/ps") { send(200, { models: [] }); return; }
    if (req.url === "/api/show") {
      let raw = "";
      req.on("data", (c: Buffer) => { raw += c.toString(); });
      req.on("end", () => { const model = (JSON.parse(raw) as { model: string }).model; send(200, { parameters: "", capabilities: CAPS[model] }); });
      return;
    }
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/v1`;
});
afterAll(() => { server.close(); });

describe("vision detection from an Ollama server", () => {
  it("takes `vision` from the server's capabilities, not from the model name", async () => {
    isOllama = true;
    const r = await new OpenAiCompatibleVerifier().verify({ baseUrl: base, secret: null });
    const by = new Map(r.models.map((m) => [m.modelId, m.supportsVision]));
    expect(by.get("gemma4:e2b")).toBe(true); // no "vl"/"vision" in the name
    expect(by.get("qwen3.5:9b")).toBe(true);
    expect(by.get("qwen2.5:3b")).toBe(false);
  });

  it("says nothing about vision when the server is not Ollama (the name is guessed instead)", async () => {
    isOllama = false;
    const r = await new OpenAiCompatibleVerifier().verify({ baseUrl: base, secret: null });
    expect(r.ok).toBe(true);
    expect(r.models.every((m) => m.supportsVision === undefined)).toBe(true);
  });
});
