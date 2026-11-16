import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from "@nestjs/common";
import { AuthModule } from "../../auth/auth.module.js";
import { ExecutionsCoreModule } from "../../executions/executions-core.module.js";
import { EnvironmentsModule } from "../environments.module.js";
import { StreamController } from "./stream.controller.js";
import { StreamProxyMiddleware } from "./stream-proxy.middleware.js";
import { StreamProxyService } from "./stream-proxy.service.js";

@Module({
  imports: [EnvironmentsModule, ExecutionsCoreModule, AuthModule],
  controllers: [StreamController],
  providers: [StreamProxyService, StreamProxyMiddleware],
  exports: [StreamProxyService],
})
export class StreamProxyModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(StreamProxyMiddleware).forRoutes({ path: "environments/:id/stream/*splat", method: RequestMethod.GET }, { path: "environments/:id/stream/*splat", method: RequestMethod.HEAD }, { path: "environments/:id/stream/*splat", method: RequestMethod.POST });
  }
}
