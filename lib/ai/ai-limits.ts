import type { AiFeature, AiModel } from "@/lib/ai/ai-models";
import { acquireLock, storeGet, storeSet } from "@/lib/ai/ai-store";
import {
  adjustRateLimit,
  consumeAll,
  type LimitCounter,
  retryAfterSeconds,
} from "@/lib/rate-limit";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** What one student may use. */
export const STUDENT_LIMITS: Record<
  AiFeature,
  { perMinute: number; perDay: number; noun: string }
> = {
  quiz: { perMinute: 2, perDay: 5, noun: "AI quizzes" },
  chat: { perMinute: 5, perDay: 20, noun: "assistant questions" },
};

type ModelBudget = {
  requestsPerMinute: number;
  requestsPerDay: number;
  tokensPerMinute?: number;
  tokensPerDay?: number;
};

/**
 * What the whole school may send to ONE model, set just under the provider's
 * own limit. Groq: https://console.groq.com/settings/limits
 * Gemini: https://aistudio.google.com/rate-limit
 * The Anthropic figures are a spending guard, not a provider limit.
 */
export const MODEL_BUDGETS: Record<AiModel["provider"], ModelBudget> = {
  groq: {
    requestsPerMinute: 9,
    requestsPerDay: 95,
    tokensPerMinute: 7_500,
    tokensPerDay: 190_000,
  },
  gemini: {
    requestsPerMinute: 12,
    requestsPerDay: 450,
    tokensPerMinute: 200_000,
  },
  anthropic: { requestsPerMinute: 40, requestsPerDay: 1_000 },
};

/** Longer than the overall AI deadline, so a crash frees the slot by itself. */
const SLOT_TTL_MS = 70_000;

export function describeWait(resetAt: number): string {
  const seconds = retryAfterSeconds(resetAt);
  const [value, unit] =
    seconds < 60
      ? [seconds, "second"]
      : seconds < 3600
        ? [Math.ceil(seconds / 60), "minute"]
        : [Math.ceil(seconds / 3600), "hour"];
  return `${value} ${unit}${value === 1 ? "" : "s"}`;
}

export type StudentSlot =
  | {
      ok: true;
      release: () => Promise<void>;
      /** Give today's allowance back when no answer was produced. */
      refund: () => Promise<void>;
    }
  | { ok: false; message: string; resetAt: number };

/** One request at a time, within the per-minute and per-day allowance. */
export async function acquireStudentSlot(
  feature: AiFeature,
  studentId: string,
): Promise<StudentSlot> {
  const release = await acquireLock(`ai:busy:${studentId}`, SLOT_TTL_MS);
  if (!release) {
    return {
      ok: false,
      message: "Please wait for your current AI request to finish.",
      resetAt: Date.now() + 5_000,
    };
  }

  const limits = STUDENT_LIMITS[feature];
  const dayKey = `ai:${feature}:day:v2:${studentId}`;
  const result = await consumeAll([
    { key: dayKey, limit: limits.perDay, windowMs: DAY_MS },
    {
      key: `ai:${feature}:min:v2:${studentId}`,
      limit: limits.perMinute,
      windowMs: MINUTE_MS,
    },
  ]);

  if (!result.allowed) {
    await release();
    const wait = describeWait(result.resetAt);
    return {
      ok: false,
      resetAt: result.resetAt,
      message:
        result.blockedKey === dayKey
          ? `You've used all ${limits.perDay} ${limits.noun} for today. Try again in ${wait}.`
          : `You're going a little fast. Try again in ${wait}.`,
    };
  }

  return { ok: true, release, refund: () => adjustRateLimit(dayKey, -1) };
}

function modelId(model: AiModel) {
  return `${model.provider}:${model.model}`;
}

export type ModelReservation =
  | {
      ok: true;
      /** Replace the token estimate with what was really used. */
      settle: (actualTokens: number) => Promise<void>;
    }
  | { ok: false; resetAt: number };

/** Reserve shared capacity on a model before calling it. */
export async function reserveModel(
  model: AiModel,
  estimatedTokens: number,
): Promise<ModelReservation> {
  const id = modelId(model);
  const coolingUntil = await storeGet<number>(`ai:cooldown:${id}`);
  if (coolingUntil && coolingUntil > Date.now()) {
    return { ok: false, resetAt: coolingUntil };
  }

  const budget = MODEL_BUDGETS[model.provider];
  const tokenCounters: LimitCounter[] = [];
  if (budget.tokensPerMinute) {
    tokenCounters.push({
      key: `ai:model:${id}:tpm`,
      limit: budget.tokensPerMinute,
      windowMs: MINUTE_MS,
      cost: estimatedTokens,
    });
  }
  if (budget.tokensPerDay) {
    tokenCounters.push({
      key: `ai:model:${id}:tpd`,
      limit: budget.tokensPerDay,
      windowMs: DAY_MS,
      cost: estimatedTokens,
    });
  }

  const result = await consumeAll([
    {
      key: `ai:model:${id}:rpd`,
      limit: budget.requestsPerDay,
      windowMs: DAY_MS,
    },
    {
      key: `ai:model:${id}:rpm`,
      limit: budget.requestsPerMinute,
      windowMs: MINUTE_MS,
    },
    ...tokenCounters,
  ]);
  if (!result.allowed) return { ok: false, resetAt: result.resetAt };

  return {
    ok: true,
    settle: async (actualTokens) => {
      await Promise.all(
        tokenCounters.map((c) =>
          adjustRateLimit(c.key, actualTokens - estimatedTokens),
        ),
      );
    },
  };
}

/** Skip a model for a while after it refuses us. Returns when it is usable. */
export async function coolDownModel(
  model: AiModel,
  durationMs: number,
): Promise<number> {
  const ms = Math.min(Math.max(durationMs, 2_000), 60 * MINUTE_MS);
  const until = Date.now() + ms;
  await storeSet(`ai:cooldown:${modelId(model)}`, until, ms);
  return until;
}
