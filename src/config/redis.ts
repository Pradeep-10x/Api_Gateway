import IORedis, { Redis } from "ioredis";
import { env } from "./env";

// Main client: rate-limit buckets, block keys, route/policy caches.
export const redis: Redis = new IORedis(env.redisUrl, {
  maxRetriesPerRequest: 1,
  commandTimeout: 2000,
  lazyConnect: false,
});

// BullMQ requires its own connection with `maxRetriesPerRequest: null`.
export function makeQueueConnection(): Redis {
  return new IORedis(env.queueRedisUrl, { maxRetriesPerRequest: null });
}
