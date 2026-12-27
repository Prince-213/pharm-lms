import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { acquireStudentSlot, STUDENT_LIMITS } from "@/lib/ai/ai-limits";
import { resetMemoryStore } from "@/lib/ai/ai-store";
import {
  adjustRateLimit,
  checkRateLimit,
  consumeAll,
  resetMemoryRateLimits,
} from "@/lib/rate-limit";

beforeEach(() => {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  resetMemoryRateLimits();
  resetMemoryStore();
  mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
});
afterEach(() => mock.timers.reset());

async function spendOne(feature: "quiz" | "chat", student = "s1") {
  const slot = await acquireStudentSlot(feature, student);
  if (slot.ok) await slot.release();
  return slot;
}

describe("rate limits", () => {
  it("blocks over the limit and recovers after the window", async () => {
    const options = { limit: 1, windowMs: 1000 };
    assert.equal((await checkRateLimit("k", options)).allowed, true);
    assert.equal((await checkRateLimit("k", options)).allowed, false);
    mock.timers.tick(1001);
    assert.equal((await checkRateLimit("k", options)).allowed, true);
  });

  it("charges nothing when any counter is full", async () => {
    const day = { key: "day", limit: 5, windowMs: 1000 };
    const full = { key: "min", limit: 0, windowMs: 1000 };
    assert.equal((await consumeAll([day, full])).allowed, false);
    assert.equal((await consumeAll([{ ...day, cost: 5 }])).allowed, true);
  });

  it("refunds without going below zero", async () => {
    const counter = { key: "r", limit: 1, windowMs: 1000 };
    await consumeAll([counter]);
    await adjustRateLimit("r", -5);
    assert.equal((await consumeAll([counter])).allowed, true);
    assert.equal((await consumeAll([counter])).allowed, false);
  });
});

describe("student allowance", () => {
  it("allows one request at a time", async () => {
    const first = await acquireStudentSlot("chat", "s1");
    assert.ok(first.ok);
    const second = await acquireStudentSlot("quiz", "s1");
    assert.ok(!second.ok && /current AI request/.test(second.message));
    assert.ok((await acquireStudentSlot("chat", "s2")).ok);
    await first.release();
    assert.ok((await acquireStudentSlot("chat", "s1")).ok);
  });

  it("limits per minute, then per day, with a clear message", async () => {
    const { perMinute, perDay } = STUDENT_LIMITS.quiz;
    for (let i = 0; i < perMinute; i++) assert.ok((await spendOne("quiz")).ok);
    const fast = await spendOne("quiz");
    assert.ok(!fast.ok && /a little fast.*(second|minute)/.test(fast.message));

    for (let i = perMinute; i < perDay; i++) {
      mock.timers.tick(60_001);
      assert.ok((await spendOne("quiz")).ok);
    }
    mock.timers.tick(60_001);
    const done = await spendOne("quiz");
    assert.ok(!done.ok && /for today.*24 hours/.test(done.message));
  });

  it("does not spend the daily allowance on refunded requests", async () => {
    for (let i = 0; i < STUDENT_LIMITS.quiz.perDay + 2; i++) {
      const slot = await acquireStudentSlot("quiz", "s1");
      assert.ok(slot.ok);
      await slot.refund();
      await slot.release();
      mock.timers.tick(60_001);
    }
  });
});
