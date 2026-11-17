import { join } from "node:path";
import type { ClaimBundle } from "@nexus/contracts";
import { ScriptedProvider } from "@nexus/testkit";
import { AnthropicDirectEngine } from "./anthropic-direct/anthropic-direct-engine.js";
import { MastraEngine } from "./mastra/mastra-engine.js";
import { OpenAICompatibleEngine } from "./openai-compatible/openai-compatible-engine.js";
import type { ReasoningEngine } from "./port.js";
import { ScriptedEngine } from "./scripted/scripted-engine.js";

export function engineFor(bundle: ClaimBundle, config: { scriptedProvider: boolean; engine: "mastra" | "direct"; scriptDir: string | undefined; scriptFile: string | undefined }): ReasoningEngine {
  if (bundle.model.providerKind === "scripted" || config.scriptedProvider) {
    const dir = config.scriptDir ?? join(process.cwd(), "../../packages/testkit/scripts");
    // Dev/test only: a task starting with `script:<name>` picks `<scriptDir>/<name>.json` (name restricted to [a-z0-9-]).
    const picked = /^script:([a-z0-9-]{1,64})(?:\s|$)/.exec(bundle.execution.task)?.[1];
    const file = picked ? join(dir, `${picked}.json`) : (config.scriptFile ?? join(dir, "clock-and-calculator.json"));
    // each assistant entry in the transcript is a model turn already taken: a resumed run continues the script, not restarts it
    const taken = bundle.transcript.filter((entry) => entry.role === "assistant").length;
    return new ScriptedEngine(ScriptedProvider.fromFile(file).skip(taken));
  }
  if (bundle.model.providerKind === "anthropic") {
    if (!bundle.model.apiKey) throw new Error("Anthropic claim is missing an API key");
    return config.engine === "direct" ? new AnthropicDirectEngine(bundle.model.apiKey, bundle.model.baseUrl) : new MastraEngine({ providerId: "anthropic", apiKey: bundle.model.apiKey, ...(bundle.model.baseUrl ? { baseUrl: bundle.model.baseUrl } : {}) });
  }
  return new OpenAICompatibleEngine({ baseUrl: bundle.model.baseUrl ?? "http://127.0.0.1:11434/v1", ...(bundle.model.apiKey ? { apiKey: bundle.model.apiKey } : {}) });
}
