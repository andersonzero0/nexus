import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { OLLAMA_DEFAULT_NUM_CTX, OpenAiCompatibleVerifier } from "../../src/modules/providers/verifiers/openai-compatible.verifier.js";

// R10: the EFFECTIVE window of an Ollama model — what it truncates to — never its trained length.

interface Fake {
  readonly server: Server;
  readonly base: string;
  readonly seen: Array<{ method: string; url: string; auth: string | undefined }>;
}
let current: Fake | undefined;

async function serve(routes: Record<string, (req: IncomingMessage) => unknown>): Promise<Fake> {
  const seen: Fake["seen"] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seen.push({ method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization });
    const handler = routes[`${req.method ?? ""} ${req.url ?? ""}`];
    const body = handler?.(req);
    if (body === undefined) {
      res.statusCode = 404;
      res.end("{}");
      return;
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  current = { server, base: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, seen };
  return current;
}
afterEach(async () => {
  await new Promise<void>((r) => { if (current) current.server.close(() => { r(); }); else r(); });
  current = undefined;
});

const models = (...ids: string[]) => ({ data: ids.map((id) => ({ id })) });
const verify = (f: Fake, secret: string | null = null) => new OpenAiCompatibleVerifier().verify({ baseUrl: `${f.base}/v1`, secret });

describe("openai-compatible window probe (R10)", () => {
  it("uses the loaded model's context_length from /api/ps (runtime_probe)", async () => {
    const f = await serve({
      "GET /v1/models": () => models("llama3:latest"),
      "GET /api/version": () => ({ version: "0.5.1" }),
      "GET /api/ps": () => ({ models: [{ name: "llama3:latest", model: "llama3:latest", context_length: 8_192 }] }),
    });
    const r = await verify(f);
    expect(r.models).toEqual([{ modelId: "llama3:latest", displayName: "llama3:latest", contextWindow: 8_192, contextWindowSource: "runtime_probe" }]);
  });

  it("reads num_ctx from /api/show parameters when the model is not loaded, never the trained length", async () => {
    const f = await serve({
      "GET /v1/models": () => models("qwen3"),
      "GET /api/version": () => ({ version: "0.5.1" }),
      "GET /api/ps": () => ({ models: [] }),
      "POST /api/show": () => ({ parameters: "stop \"<|im_end|>\"\nnum_ctx                        16384\ntemperature 0.7", model_info: { "qwen3.context_length": 262_144 } }),
    });
    const r = await verify(f);
    expect(r.models[0]).toMatchObject({ contextWindow: 16_384, contextWindowSource: "runtime_probe" });
  });

  it("falls back to Ollama's default of 4,096, marked assumed_default", async () => {
    const f = await serve({
      "GET /v1/models": () => models("mistral"),
      "GET /api/version": () => ({ version: "0.5.1" }),
      "GET /api/ps": () => ({ models: [] }),
      "POST /api/show": () => ({ parameters: "stop \"[INST]\"", model_info: { "llama.context_length": 32_768 } }),
    });
    const r = await verify(f);
    expect(OLLAMA_DEFAULT_NUM_CTX).toBe(4_096);
    expect(r.models[0]).toMatchObject({ contextWindow: 4_096, contextWindowSource: "assumed_default" });
  });

  it("reports no window for a server that is not Ollama", async () => {
    const f = await serve({ "GET /v1/models": () => models("some-model") });
    const r = await verify(f);
    expect(r.ok).toBe(true);
    expect(r.models).toEqual([{ modelId: "some-model", displayName: "some-model" }]);
  });

  it("asks only the configured server and sends its credential", async () => {
    const f = await serve({
      "GET /v1/models": () => models("m"),
      "GET /api/version": () => ({ version: "0.5.1" }),
      "GET /api/ps": () => ({ models: [] }),
      "POST /api/show": () => ({ parameters: "" }),
    });
    await verify(f, "s3cret");
    expect(f.seen.map((s) => `${s.method} ${s.url}`)).toEqual(["GET /v1/models", "GET /api/version", "GET /api/ps", "POST /api/show"]);
    expect(f.seen.every((s) => s.auth === "Bearer s3cret")).toBe(true);
  });
});
