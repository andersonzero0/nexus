import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from "@nestjs/common";
import { LoginBodySchema, SESSION_COOKIE, SetupBodySchema, type AuthState } from "@nexus/contracts";
import type { Response } from "express";
import { parseCookies } from "../../common/cookies.js";
import { Public } from "../../common/public.decorator.js";
import { ZodValidationPipe } from "../../common/zod-validation.pipe.js";
import { AuthService } from "./auth.service.js";
import type { AuthedRequest } from "./session.guard.js";

const cookie = (token: string, maxAgeS: number): string =>
  `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${String(maxAgeS)}`;
const clearedCookie = `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;

@Controller("auth")
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Public()
  @Get("state")
  async state(@Req() req: AuthedRequest): Promise<AuthState> {
    const [setupRequired, session] = await Promise.all([this.auth.setupRequired(), this.auth.validate(parseCookies(req.headers.cookie)[SESSION_COOKIE])]);
    return { setupRequired, authenticated: session !== null };
  }

  @Public()
  @Post("setup")
  @HttpCode(204)
  async setup(@Body(new ZodValidationPipe(SetupBodySchema)) body: { passphrase: string }, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.setup(body.passphrase);
    const { token, maxAgeS } = await this.auth.login(body.passphrase);
    res.setHeader("Set-Cookie", cookie(token, maxAgeS));
  }

  @Public()
  @Post("login")
  @HttpCode(204)
  async login(@Body(new ZodValidationPipe(LoginBodySchema)) body: { passphrase: string }, @Res({ passthrough: true }) res: Response): Promise<void> {
    const { token, maxAgeS } = await this.auth.login(body.passphrase);
    res.setHeader("Set-Cookie", cookie(token, maxAgeS));
  }

  @Post("logout")
  @HttpCode(204)
  async logout(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response): Promise<void> {
    if (req.session) await this.auth.logout(req.session.sessionId, req.session.ownerId);
    res.setHeader("Set-Cookie", clearedCookie);
  }
}
