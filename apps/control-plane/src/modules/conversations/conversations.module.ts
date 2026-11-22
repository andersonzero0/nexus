import { Module } from "@nestjs/common";
import { AgentsCoreModule } from "../agents/agents-core.module.js";
import { AgentsModule } from "../agents/agents.module.js";
import { ExecutionsCoreModule } from "../executions/executions-core.module.js";
import { ProvidersModule } from "../providers/providers.module.js";
import { ExecutionsModule } from "../executions/executions.module.js";
import { ConversationEventsService } from "./conversation-events.service.js";
import { HandoffService } from "./handoff.service.js";
import { InboxService } from "./inbox.service.js";
import { StopService } from "./stop.service.js";
import { ConversationLifecycleService } from "./conversation-lifecycle.service.js";
import { ConversationsController } from "./conversations.controller.js";
import { ConversationsQueryService } from "./conversations-query.service.js";
import { ConversationsService } from "./conversations.service.js";
import { TurnsService } from "./turns.service.js";

/**
 * Spec 003: agent conversations. A conversation is a chain of turns, each turn a normal execution created through the shared
 * submission core. The module orchestrates the executions module and never imports adapters or permissions (dependency-cruiser).
 * Realtime is global (RealtimeModule).
 */
@Module({
  imports: [ExecutionsCoreModule, ExecutionsModule, AgentsCoreModule, AgentsModule, ProvidersModule],
  controllers: [ConversationsController],
  providers: [ConversationEventsService, ConversationsQueryService, TurnsService, ConversationsService, InboxService, StopService, ConversationLifecycleService, HandoffService],
  exports: [ConversationsService, ConversationsQueryService, TurnsService, ConversationEventsService, InboxService],
})
export class ConversationsModule {}
