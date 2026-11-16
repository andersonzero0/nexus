import { Module } from "@nestjs/common";
import { SCRIPTED_PROVIDER_SPEC, createModelProviderRegistry } from "@nexus/contracts";
import { CONFIG, type NexusConfig } from "../../infra/config/config.js";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { ModelCatalogService } from "./model-catalog.service.js";
import { ProvidersController } from "./providers.controller.js";
import { MODEL_PROVIDER_REGISTRY, PROVIDER_VERIFIERS, ProvidersService } from "./providers.service.js";
import { AnthropicVerifier } from "./verifiers/anthropic.verifier.js";
import { OpenAiCompatibleVerifier } from "./verifiers/openai-compatible.verifier.js";
import { ScriptedVerifier } from "./verifiers/scripted.verifier.js";
import type { ProviderVerifier } from "./verifiers/verifier.js";

@Module({
  imports: [AgentsCoreModule],
  controllers: [ProvidersController],
  providers: [
    {
      provide: MODEL_PROVIDER_REGISTRY,
      inject: [CONFIG],
      // The scripted kind is a third, fake provider enabled only for dev/test (T109): adding it touches no agent,
      // execution or permission code, which is exactly what the extensibility contract test asserts.
      useFactory: (config: NexusConfig) => {
        const registry = createModelProviderRegistry();
        if (config.scriptedProvider) registry.register(SCRIPTED_PROVIDER_SPEC);
        return registry;
      },
    },
    {
      provide: PROVIDER_VERIFIERS,
      inject: [CONFIG],
      useFactory: (config: NexusConfig): ProviderVerifier[] => [new AnthropicVerifier(), new OpenAiCompatibleVerifier(), ...(config.scriptedProvider ? [new ScriptedVerifier()] : [])],
    },
    ModelCatalogService,
    ProvidersService,
  ],
  exports: [ProvidersService, ModelCatalogService, MODEL_PROVIDER_REGISTRY],
})
export class ProvidersModule {}
