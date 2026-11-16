import { Global, Inject, Injectable, Module, type OnApplicationShutdown } from "@nestjs/common";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { CONFIG, type NexusConfig } from "../config/config.js";

export const EXECUTIONS_QUEUE_NAME = "executions";
/** Pub/sub channel for fast control signals such as cancel (research R4). */
export const EXECUTION_CONTROL_CHANNEL = "nexus:execution-control";

export const EXECUTIONS_QUEUE = Symbol("EXECUTIONS_QUEUE");
export const REDIS_PUBLISHER = Symbol("REDIS_PUBLISHER");

export function createRedis(url: string): Redis {
  // BullMQ requires maxRetriesPerRequest: null on connections it blocks on.
  const redis = new Redis(url, { maxRetriesPerRequest: null, lazyConnect: false });
  redis.on("error", (err: Error) => {
    console.error("redis error", err.message);
  });
  return redis;
}

@Injectable()
class QueueLifecycle implements OnApplicationShutdown {
  constructor(
    @Inject(EXECUTIONS_QUEUE) private readonly queue: Queue,
    @Inject(REDIS_PUBLISHER) private readonly redis: Redis,
  ) {}
  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
    this.redis.disconnect();
  }
}

@Global()
@Module({
  providers: [
    { provide: REDIS_PUBLISHER, inject: [CONFIG], useFactory: (c: NexusConfig) => createRedis(c.redisUrl) },
    {
      provide: EXECUTIONS_QUEUE,
      inject: [CONFIG],
      // default job options: no automatic attempts; the StepLoop owns retries (research R4)
      useFactory: (c: NexusConfig) =>
        new Queue(EXECUTIONS_QUEUE_NAME, { connection: createRedis(c.redisUrl), defaultJobOptions: { attempts: 1, removeOnComplete: 1000, removeOnFail: 5000 } }),
    },
    QueueLifecycle,
  ],
  exports: [EXECUTIONS_QUEUE, REDIS_PUBLISHER],
})
export class QueueModule {}
