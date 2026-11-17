import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from "@nestjs/common";
import {
  ApprovalDecisionSchema,
  ApprovalListQuerySchema,
  ApprovalPolicyCreateSchema,
  ApprovalPolicyPatchSchema,
  type ApprovalDecision,
  type ApprovalListQuery,
  type ApprovalPolicy,
  type ApprovalPolicyCreate,
  type ApprovalPolicyPatch,
  type ApprovalRequest,
} from "@nexus/contracts";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import type { AuthedRequest } from "../auth/session.guard.js";
import { ApprovalPoliciesService } from "./approval-policies.service.js";
import { ApprovalViewService } from "./approval-view.service.js";
import { ContinuationService } from "./continuation.service.js";

const owner = (req: AuthedRequest): string => req.session?.ownerId ?? "";
const IdPipe = new ZodValidationPipe(z.uuid());

/**
 * `/approvals` and `/approval-policies` — the signed-in user only (FR-037): no route of the internal runtime API reaches
 * either, and the decision body carries a note, never parameters (what is approved is what was requested).
 */
@Controller()
export class ApprovalsController {
  constructor(
    @Inject(ApprovalViewService) private readonly view: ApprovalViewService,
    @Inject(ContinuationService) private readonly continuation: ContinuationService,
    @Inject(ApprovalPoliciesService) private readonly policies: ApprovalPoliciesService,
  ) {}

  @Get("approvals")
  list(@Req() req: AuthedRequest, @Query(new ZodValidationPipe(ApprovalListQuerySchema)) q: ApprovalListQuery): Promise<ApprovalRequest[]> {
    return this.view.list(owner(req), q);
  }

  @Get("approvals/:id")
  get(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<ApprovalRequest> {
    return this.view.get(owner(req), id);
  }

  @Post("approvals/:id/approve")
  @HttpCode(200)
  approve(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(ApprovalDecisionSchema)) body: ApprovalDecision): Promise<ApprovalRequest> {
    return this.continuation.approve(owner(req), id, body.note);
  }

  @Post("approvals/:id/reject")
  @HttpCode(200)
  reject(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(ApprovalDecisionSchema)) body: ApprovalDecision): Promise<ApprovalRequest> {
    return this.continuation.reject(owner(req), id, body.note);
  }

  @Get("approval-policies")
  listPolicies(@Req() req: AuthedRequest): Promise<ApprovalPolicy[]> {
    return this.policies.list(owner(req));
  }

  @Post("approval-policies")
  @HttpCode(201)
  createPolicy(@Req() req: AuthedRequest, @Body(new ZodValidationPipe(ApprovalPolicyCreateSchema)) body: ApprovalPolicyCreate): Promise<ApprovalPolicy> {
    return this.policies.create(owner(req), body);
  }

  @Patch("approval-policies/:id")
  patchPolicy(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string, @Body(new ZodValidationPipe(ApprovalPolicyPatchSchema)) body: ApprovalPolicyPatch): Promise<ApprovalPolicy> {
    return this.policies.patch(owner(req), id, body);
  }

  @Delete("approval-policies/:id")
  @HttpCode(204)
  async removePolicy(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<void> {
    await this.policies.remove(owner(req), id);
  }
}
