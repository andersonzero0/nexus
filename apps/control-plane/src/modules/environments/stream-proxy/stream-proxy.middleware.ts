import { Inject, Injectable, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { StreamProxyService } from "./stream-proxy.service.js";

/** Routes `/api/environments/:id/stream/(view|control)/**` to the proxy, before the Nest router and its guards. */
@Injectable()
export class StreamProxyMiddleware implements NestMiddleware {
  constructor(@Inject(StreamProxyService) private readonly proxy: StreamProxyService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (!/\/stream\/(view|control)(\/|$|\?)/i.test(req.originalUrl)) {
      next();
      return;
    }
    void this.proxy.proxyHttp(req, res).catch(() => {
      if (!res.headersSent) res.status(502).end();
      else res.destroy();
    });
  }
}
