import { join } from "node:path";
import type { ClaimBundle } from "@nexus/contracts";
import { ScriptedProvider, scriptNameFromTranscript } from "@nexus/testkit";
import { AnthropicDirectEngine } from "./anthropic-direct/anthropic-direct-engine.js";
import { MastraEngine } from "./mastra/mastra-engine.js";
import { OpenAICompatibleEngine } from "./openai-compatible/openai-compatible-engine.js";
import type { ReasoningEngine } from "./port.js";
import { ScriptedEngine } from "./scripted/scripted-engine.js";

/** The part of a claim an engine needs: a prompt Test builds the same shape from its own bundle. */
export interface EngineSource {
  readonly model: Pick<ClaimBundle["model"], "providerKind" | "baseUrl" | "apiKey" | "contextWindow">;
  readonly transcript: ClaimBundle["transcript"];
  readonly execution: { readonly task: string; readonly conversation?: Pick<NonNullable<ClaimBundle["execution"]["conversation"]>, "kind"> | undefined };
}

export function engineFor(bundle: EngineSource, config: { scriptedProvider: boolean; engine: "mastra" | "direct"; scriptDir: string | undefined; scriptFile: string | undefined }): ReasoningEngine {
  if (bundle.model.providerKind === "scripted" || config.scriptedProvider) {
    const dir = config.scriptDir ?? join(process.cwd(), "../../packages/testkit/scripts");
    // Dev/test only: the first user text block of the transcript starting with `script:<name>` picks `<scriptDir>/<name>.json`
    // (name restricted to [a-z0-9-]). For a task that block is the task; for a conversation it is the first owner message that
    // names a script (a handoff-note seed entry does not start with `script:` and is skipped).
    const picked = scriptNameFromTranscript(bundle.transcript) ?? /^script:([a-z0-9-]{1,64})(?:\s|$)/.exec(bundle.execution.task)?.[1];
    const file = picked ? join(dir, `${picked}.json`) : (config.scriptFile ?? join(dir, "clock-and-calculator.json"));
    // each assistant entry in the transcript is a model turn already taken: a resumed run continues the script, not restarts it
    const taken = bundle.transcript.filter((entry) => entry.role === "assistant").length;
    const conversation = bundle.execution.conversation;
    return new ScriptedEngine(ScriptedProvider.fromFile(file).skip(taken), {
      ...(conversation && bundle.model.contextWindow !== undefined ? { window: bundle.model.contextWindow } : {}),
      ...(conversation ? { kind: conversation.kind } : {}),
    });
  }
  if (bundle.model.providerKind === "anthropic") {
    if (!bundle.model.apiKey) throw new Error("Anthropic claim is missing an API key");
    return config.engine === "direct" ? new AnthropicDirectEngine(bundle.model.apiKey, bundle.model.baseUrl) : new MastraEngine({ providerId: "anthropic", apiKey: bundle.model.apiKey, ...(bundle.model.baseUrl ? { baseUrl: bundle.model.baseUrl } : {}) });
  }
  return new OpenAICompatibleEngine({ baseUrl: bundle.model.baseUrl ?? "http://127.0.0.1:11434/v1", ...(bundle.model.apiKey ? { apiKey: bundle.model.apiKey } : {}) });
}
