import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from "@nestjs/common";
import { StreamSessionRequestSchema, type StreamSession } from "@nexus/contracts";
import type { Response } from "express";
import { z } from "zod";
import { ZodValidationPipe } from "../../../common/zod-validation.pipe.js";
import { unauthenticated } from "../../../common/errors.js";
import type { AuthedRequest } from "../../auth/session.guard.js";
import { STREAM_COOKIE, StreamProxyService } from "./stream-proxy.service.js";

const IdPipe = new ZodValidationPipe(z.uuid());
const BodyPipe = new ZodValidationPipe(StreamSessionRequestSchema);

@Controller("environments/:id/stream")
export class StreamController {
  constructor(@Inject(StreamProxyService) private readonly stream: StreamProxyService) {}

  /** `POST /environments/:id/stream/session`: a token for this login session, this environment and this mode. */
  @Post("session")
  @HttpCode(200)
  async session(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response, @Param("id", IdPipe) id: string, @Body(BodyPipe) body: { mode: "view" | "control" }): Promise<StreamSession> {
    if (!req.session) throw unauthenticated();
    const s = await this.stream.createSession(req.session.ownerId, req.session.sessionId, id, body.mode);
    // The page and its sub-requests carry the token in this cookie, scoped to the stream path only.
    res.cookie(STREAM_COOKIE, s.token, { httpOnly: true, sameSite: "strict", path: s.streamPath, expires: new Date(s.expiresAt), secure: false });
    return s;
  }

  /** `GET /environments/:id/stream/status`: whether a stream is connected (drives the monitor's fallback and reconnect states). */
  @Get("status")
  status(@Req() req: AuthedRequest, @Param("id", IdPipe) id: string): Promise<{ connected: boolean }> {
    return this.stream.status(req.session?.ownerId ?? "", id);
  }
}
