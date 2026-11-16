import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";

export interface TestPostgres {
  readonly url: string;
  stop(): Promise<void>;
}
export interface TestRedis {
  readonly url: string;
  stop(): Promise<void>;
}

/** Starts a throwaway PostgreSQL 18 (matches deploy/compose.yaml). */
export async function startPostgres(image = "postgres:18"): Promise<TestPostgres> {
  const c: StartedPostgreSqlContainer = await new PostgreSqlContainer(image).withUsername("nexus").withPassword("nexus-test").withDatabase("nexus").start();
  return { url: c.getConnectionUri(), stop: async () => { await c.stop(); } };
}

/** Starts a throwaway Redis 8 (matches deploy/compose.yaml). */
export async function startRedis(image = "redis:8"): Promise<TestRedis> {
  const c: StartedRedisContainer = await new RedisContainer(image).start();
  return { url: c.getConnectionUrl(), stop: async () => { await c.stop(); } };
}
