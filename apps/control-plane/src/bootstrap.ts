import "reflect-metadata";
import { type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NextFunction, Request, Response } from "express";
import { AppModule, type AppOptions } from "./app.module.js";
import type { NexusConfig } from "./infra/config/config.js";

export const API_PREFIX = "api";

export async function createApp(config: NexusConfig, options: AppOptions = {}): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule.forRoot(config, options), { logger: ["error", "warn"] });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  const http = app.getHttpAdapter().getInstance() as { disable(name: string): void };
  http.disable("x-powered-by");
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  return app;
}
