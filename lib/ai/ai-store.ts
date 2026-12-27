import { randomUUID } from "node:crypto";
import { getRedis } from "@/lib/redis";

/** Small expiring key/value store: Redis when configured, else this process. */

const memory = new Map<string, { value: unknown; expiresAt: number }>();
const MAX_MEMORY_KEYS = 500;

const RELEASE_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`;

function memoryGet<T>(key: string): T | null {
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memory.delete(key);
    return null;
  }
  return entry.value as T;
}

function memorySet(key: string, value: unknown, ttlMs: number) {
  if (memory.size >= MAX_MEMORY_KEYS) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  memory.set(key, { value, expiresAt: Date.now() + ttlMs });
}

function logRedisError(error: unknown) {
  console.error("[ai-store] Redis unavailable; using memory fallback", error);
}

export async function storeGet<T>(key: string): Promise<T | null> {
  const redis = getRedis();
  if (redis) {
    try {
      return await redis.get<T>(key);
    } catch (error) {
      logRedisError(error);
    }
  }
  return memoryGet<T>(key);
}

export async function storeSet(
  key: string,
  value: unknown,
  ttlMs: number,
): Promise<void> {
  const redis = getRedis();
  if (redis) {
    try {
      await redis.set(key, value, { px: ttlMs });
      return;
    } catch (error) {
      logRedisError(error);
    }
  }
  memorySet(key, value, ttlMs);
}

/** Returns a release function, or null when someone else holds the lock. */
export async function acquireLock(
  key: string,
  ttlMs: number,
): Promise<(() => Promise<void>) | null> {
  const owner = `lock-${randomUUID()}`;
  const redis = getRedis();
  if (redis) {
    try {
      const ok = await redis.set(key, owner, { nx: true, px: ttlMs });
      if (ok === null) return null;
      return async () => {
        try {
          await redis.eval(RELEASE_SCRIPT, [key], [owner]);
        } catch (error) {
          // The lock still expires by itself.
          console.error("[ai-store] Could not release lock", error);
        }
      };
    } catch (error) {
      logRedisError(error);
    }
  }
  if (memoryGet(key) !== null) return null;
  memorySet(key, owner, ttlMs);
  return async () => {
    if (memoryGet(key) === owner) memory.delete(key);
  };
}

/** Test helper. */
export function resetMemoryStore() {
  memory.clear();
}
