import { type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { SESSION_COOKIE } from "@nexus/contracts";
import type { Request } from "express";
import { parseCookies } from "../../common/cookies.js";
import { unauthenticated } from "../../common/errors.js";
import { IS_PUBLIC } from "../../common/public.decorator.js";
import { AuthService, type SessionInfo } from "./auth.service.js";

export type AuthedRequest = Request & { session?: SessionInfo };

/** Global guard: every route requires a valid session unless marked `@Public()`. */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [context.getHandler(), context.getClass()])) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const session = await this.auth.validate(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!session) throw unauthenticated();
    req.session = session;
    return true;
  }
}
