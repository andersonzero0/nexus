import { seedDesktopAndBrowserGrants, seedRunningDesktopEnvironment } from "@nexus/testkit";
import { CRYPTO, type CryptoService } from "../../src/infra/crypto/crypto.service.js";
import type { ConversationHarness } from "./conversation-harness.js";
import { FakeEnvAgent } from "./fake-env-agent.js";
import { FakeRuntime } from "./fake-runtime.js";

export interface DesktopFixture {
  readonly env: Awaited<ReturnType<typeof seedRunningDesktopEnvironment>>;
  readonly envAgent: FakeEnvAgent;
  /** An agent with desktop + browser grants and the given tools. */
  agent(toolKeys: string[], over?: Record<string, unknown>): Promise<{ id: string }>;
  stop(): Promise<void>;
}

/** A running desktop + browser environment backed by fakes (an env-agent that answers input), for conversation tests that need a gated tool. */
export async function startDesktopFixture(t: ConversationHarness, name = "chat-env"): Promise<DesktopFixture> {
  const envAgent = new FakeEnvAgent();
  await envAgent.start();
  const rt = new FakeRuntime(t.h.dataDir);
  await rt.start();
  rt.endpoints = { envAgentUrl: envAgent.url, streamUrl: "http://127.0.0.1:1" };
  const crypto = t.h.app.get<CryptoService>(CRYPTO);
  const env = await seedRunningDesktopEnvironment(t.h.sql, { name, seal: (p) => crypto.encrypt(p) });
  rt.envs.set(env.id, { id: env.id, secrets: env.secrets, state: "running" });
  return {
    env,
    envAgent,
    agent: async (toolKeys, over = {}) => {
      const a = await t.agent({ toolKeys, ...over });
      await seedDesktopAndBrowserGrants(t.h.sql, { ownerId: env.ownerId, agentId: a.id, desktopResourceId: env.desktop.id, browserResourceId: env.browser.id });
      return { id: a.id };
    },
    stop: async () => {
      await rt.stop();
      await envAgent.stop();
    },
  };
}
