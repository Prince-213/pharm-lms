import { NextResponse } from "next/server";
import { getRedis } from "@/lib/redis";

/**
 * Rate limiter for abuse-prone routes (AI, auth, marketing forms).
 * Uses Upstash Redis when configured; falls back to in-memory per process.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

const MAX_KEYS = 10_000;

/**
 * Increment and expiry run as one script, so a counter can never be left
 * without an expiry (which would lock its owner out permanently).
 */
const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`;

/**
 * All-or-nothing: checks every counter first and only then adds to them.
 * ARGV holds limit, windowMs, cost for each key.
 * Returns {0, 0}, or {position of the first full counter, its ttl}.
 */
const CONSUME_ALL_SCRIPT = `
for i, key in ipairs(KEYS) do
  local o = (i - 1) * 3
  local used = tonumber(redis.call('GET', key) or '0')
  if used + tonumber(ARGV[o + 3]) > tonumber(ARGV[o + 1]) then
    local ttl = redis.call('PTTL', key)
    if ttl < 0 then ttl = tonumber(ARGV[o + 2]) end
    return {i, ttl}
  end
end
for i, key in ipairs(KEYS) do
  local o = (i - 1) * 3
  redis.call('INCRBY', key, ARGV[o + 3])
  if redis.call('PTTL', key) < 0 then
    redis.call('PEXPIRE', key, ARGV[o + 2])
  end
end
return {0, 0}
`;

/** Adjusts a live counter without going below zero or reviving an expired one. */
const ADJUST_SCRIPT = `
local used = redis.call('GET', KEYS[1])
if not used then return 0 end
local delta = math.max(tonumber(ARGV[1]), -tonumber(used))
return redis.call('INCRBY', KEYS[1], delta)
`;

function pruneExpired(now: number) {
  if (buckets.size < MAX_KEYS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

function memoryBucket(key: string, windowMs: number): Bucket {
  const now = Date.now();
  pruneExpired(now);
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  return bucket;
}

export type RateLimitOptions = {
  /** Max requests per window */
  limit: number;
  /** Window length in milliseconds */
  windowMs: number;
};

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  resetAt: number;
};

function toResult(
  count: number,
  resetAt: number,
  options: RateLimitOptions,
): RateLimitResult {
  return {
    allowed: count <= options.limit,
    remaining: Math.max(0, options.limit - count),
    resetAt,
  };
}

export async function checkRateLimit(
  key: string,
  options: RateLimitOptions,
): Promise<RateLimitResult> {
  const redis = getRedis();
  if (redis) {
    try {
      const [count, ttl] = await redis.eval<[number], [number, number]>(
        INCREMENT_SCRIPT,
        [`rl:${key}`],
        [options.windowMs],
      );
      return toResult(count, Date.now() + ttl, options);
    } catch (error) {
      console.error(
        "[rate-limit] Redis unavailable; using memory fallback",
        error,
      );
    }
  }
  const bucket = memoryBucket(key, options.windowMs);
  bucket.count += 1;
  return toResult(bucket.count, bucket.resetAt, options);
}

export type LimitCounter = RateLimitOptions & {
  key: string;
  /** Units to add; defaults to 1. */
  cost?: number;
};

export type ConsumeAllResult =
  | { allowed: true }
  | { allowed: false; blockedKey: string; resetAt: number };

/**
 * Consume several limits together. If any one is full, none is charged, so a
 * rejected request never uses up the other allowances.
 */
export async function consumeAll(
  counters: LimitCounter[],
): Promise<ConsumeAllResult> {
  if (!counters.length) return { allowed: true };

  const redis = getRedis();
  if (redis) {
    try {
      const [blocked, ttl] = await redis.eval<number[], [number, number]>(
        CONSUME_ALL_SCRIPT,
        counters.map((c) => `rl:${c.key}`),
        counters.flatMap((c) => [c.limit, c.windowMs, c.cost ?? 1]),
      );
      if (blocked === 0) return { allowed: true };
      return {
        allowed: false,
        blockedKey: counters[blocked - 1].key,
        resetAt: Date.now() + ttl,
      };
    } catch (error) {
      console.error(
        "[rate-limit] Redis unavailable; using memory fallback",
        error,
      );
    }
  }

  const live = counters.map((c) => ({
    counter: c,
    bucket: memoryBucket(c.key, c.windowMs),
  }));
  for (const { counter, bucket } of live) {
    if (bucket.count + (counter.cost ?? 1) > counter.limit) {
      return {
        allowed: false,
        blockedKey: counter.key,
        resetAt: bucket.resetAt,
      };
    }
  }
  for (const { counter, bucket } of live) bucket.count += counter.cost ?? 1;
  return { allowed: true };
}

/** Refund (negative) or correct (positive) a counter. Never throws. */
export async function adjustRateLimit(
  key: string,
  delta: number,
): Promise<void> {
  const change = Math.round(delta);
  if (!change) return;
  const redis = getRedis();
  if (redis) {
    try {
      await redis.eval(ADJUST_SCRIPT, [`rl:${key}`], [change]);
      return;
    } catch (error) {
      console.error("[rate-limit] Could not adjust counter", error);
    }
  }
  const bucket = buckets.get(key);
  if (bucket && bucket.resetAt > Date.now()) {
    bucket.count = Math.max(0, bucket.count + change);
  }
}

/** Test helper: clears the in-memory counters. */
export function resetMemoryRateLimits() {
  buckets.clear();
}

export function retryAfterSeconds(resetAt: number) {
  return Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
}

export function rateLimitResponse(
  resetAt: number,
  message = "Too many requests. Please try again shortly.",
) {
  return NextResponse.json(
    { error: message },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSeconds(resetAt)) },
    },
  );
}
