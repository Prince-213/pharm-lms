import { Redis } from "@upstash/redis";

let redisClient: Redis | null | undefined;

/** Shared Upstash client, or null when Redis is not configured. */
export function getRedis(): Redis | null {
  if (redisClient !== undefined) return redisClient;
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  redisClient = url && token ? new Redis({ url, token }) : null;
  return redisClient;
}
