import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import {
  ConversationEventsQuerySchema,
  ConversationListQuerySchema,
  ConversationPatchSchema,
  CreateConversationBodySchema,
  HandoffConfirmBodySchema,
  HandoffCreateBodySchema,
  SendMessageBodySchema,
  TurnsQuerySchema,
  type ConversationDetail,
  type ConversationEventsQuery,
  type ConversationListQuery,
  type ConversationPatch,
  type ConversationSummary,
  type CreateConversationBody,
  type CreateConversationResponse,
  type Handoff,
  type HandoffConfirmBody,
  type HandoffConfirmResponse,
  type HandoffCreateBody,
  type Page,
  type ResumeConversationResponse,
  type SendMessageBody,
  type SendMessageResponse,
  type StopConversationResponse,
  type TurnsPage,
  type TurnsQuery,
} from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import type { WireEvent } from "../realtime/event-source.js";
import { ConversationLifecycleService } from "./conversation-lifecycle.service.js";
import { ConversationsQueryService } from "./conversations-query.service.js";
import { ConversationsService } from "./conversations.service.js";
import { HandoffService } from "./handoff.service.js";
import { StopService } from "./stop.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/** Spec 003 REST surface (contracts/rest-api.md). Every route is owner-scoped (404 for another owner's ids) and CSRF-guarded globally. */
@Controller()
export class ConversationsController {
  constructor(
    @Inject(ConversationsService) private readonly conversations: ConversationsService,
    @Inject(ConversationsQueryService) private readonly queries: ConversationsQueryService,
    @Inject(StopService) private readonly stopper: StopService,
    @Inject(ConversationLifecycleService) private readonly lifecycle: ConversationLifecycleService,
    @Inject(HandoffService) private readonly handoffs: HandoffService,
  ) {}

  @Get("conversations")
  listRecent(@Req() req: AuthedRequest, @Query(new ZodValidationPipe(ConversationListQuerySchema)) q: ConversationListQuery): Promise<Page<ConversationSummary>> {
    return this.queries.listRecent(owner(req), q);
  }

  @Get("agents/:agentId/conversations")
  list(@Req() req: AuthedRequest, @Param("agentId", IdPipe) agentId: string, @Query(new ZodValidationPipe(ConversationListQuerySchema)) q: ConversationListQuery): Promise<Page<ConversationSummary>> {
    return this.queries.list(owner(req), agentId, q);
  }

  @Post("agents/:agentId/conversations")
  @HttpCode(201)
  create(@Req() req: AuthedRequest, @Param("agentId", IdPipe) agentId: string, @Body(new ZodValidationPipe(CreateConversationBodySchema)) body: CreateConversationBody): Promise<CreateConversationResponse> {
    return this.conversations.create(owner(req), agentId, body);
  }

  @Get("conversations/:id")
  detail(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ConversationDetail> {
    return this.queries.detail(owner(req), id);
  }

  @Patch("conversations/:id")
  update(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(ConversationPatchSchema)) body: ConversationPatch): Promise<ConversationSummary> {
    return this.conversations.update(owner(req), id, body);
  }

  @Delete("conversations/:id")
  @HttpCode(204)
  async remove(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.lifecycle.remove(owner(req), id);
  }

  @Post("conversations/:id/messages")
  @HttpCode(202)
  send(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(SendMessageBodySchema)) body: SendMessageBody): Promise<SendMessageResponse> {
    return this.conversations.send(owner(req), id, body);
  }

  @Post("conversations/:id/stop")
  @HttpCode(200)
  stop(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<StopConversationResponse> {
    return this.stopper.stop(owner(req), id);
  }

  @Post("conversations/:id/resume")
  @HttpCode(202)
  resume(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ResumeConversationResponse> {
    return this.conversations.resume(owner(req), id);
  }

  @Get("conversations/:id/turns")
  turns(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(TurnsQuerySchema)) q: TurnsQuery): Promise<TurnsPage> {
    return this.queries.turns(owner(req), id, q);
  }

  @Get("conversations/:id/events")
  events(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Query(new ZodValidationPipe(ConversationEventsQuerySchema)) q: ConversationEventsQuery): Promise<WireEvent[]> {
    return this.queries.eventsAfter(owner(req), id, q);
  }

  @Post("conversations/:id/handoffs")
  @HttpCode(202)
  startHandoff(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(HandoffCreateBodySchema)) body: HandoffCreateBody): Promise<Handoff> {
    return this.handoffs.create(owner(req), id, body);
  }

  @Get("conversations/:id/handoffs/:handoffId")
  handoff(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("handoffId", IdPipe) handoffId: string): Promise<Handoff> {
    return this.handoffs.get(owner(req), id, handoffId);
  }

  @Post("conversations/:id/handoffs/:handoffId/confirm")
  @HttpCode(201)
  confirmHandoff(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("handoffId", IdPipe) handoffId: string, @Body(new ZodValidationPipe(HandoffConfirmBodySchema)) body: HandoffConfirmBody): Promise<HandoffConfirmResponse> {
    return this.handoffs.confirm(owner(req), id, handoffId, body);
  }

  @Post("conversations/:id/handoffs/:handoffId/cancel")
  @HttpCode(200)
  cancelHandoff(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Param("handoffId", IdPipe) handoffId: string): Promise<Handoff> {
    return this.handoffs.cancel(owner(req), id, handoffId);
  }
}
