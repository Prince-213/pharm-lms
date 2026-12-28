import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import {
  AiBusyError,
  AiConfigurationError,
  AiProviderError,
} from "@/lib/ai/ai-errors";
import { MODEL_BUDGETS } from "@/lib/ai/ai-limits";
import { getModelChain } from "@/lib/ai/ai-models";
import { resetMemoryStore } from "@/lib/ai/ai-store";
import { chatWithCourse, generateQuiz } from "@/lib/ai/llm";
import { resetMemoryRateLimits } from "@/lib/rate-limit";

const ENV_KEYS = [
  "GROQ_API_KEY",
  "GEMINI_API_KEY",
  "ANTHROPIC_API_KEY",
  "AI_QUIZ_MODELS",
  "AI_CHAT_MODELS",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
];
const chunks = [
  {
    sectionId: "s1",
    source: "Lesson: Kinetics",
    text: "The liver metabolises drugs.",
  },
];
const question = (n: number) => ({
  question: `Question ${n}?`,
  options: ["Liver", "Kidney", "Lungs", "Skin"],
  answer: "Liver",
  explanation: "Because.",
});
const goodQuiz = JSON.stringify({ questions: [1, 2, 3, 4].map(question) });

type Call = { url: string; body: Record<string, unknown> };
let calls: Call[] = [];

function reply(text: string) {
  return Response.json({
    choices: [{ message: { content: text }, finish_reason: "stop" }],
    usage: { total_tokens: 100 },
  });
}

/** Each request takes the next response; a function may throw. */
function mockFetch(...responses: (() => Response)[]) {
  mock.method(globalThis, "fetch", async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next();
  });
}
const models = () => calls.map((c) => c.body.model);

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  resetMemoryRateLimits();
  resetMemoryStore();
  calls = [];
  mock.method(console, "log", () => {});
  mock.method(console, "warn", () => {});
  mock.method(console, "error", () => {});
});
afterEach(() => mock.restoreAll());

describe("AI provider chain", () => {
  it("reports missing configuration without calling anyone", async () => {
    mockFetch();
    await assert.rejects(generateQuiz(chunks, 4), AiConfigurationError);
    assert.equal(calls.length, 0);
  });

  it("uses Gemini before Groq for quizzes and requests JSON", async () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.GROQ_API_KEY = "q";
    mockFetch(() => reply(goodQuiz));
    assert.equal((await generateQuiz(chunks, 4)).length, 4);
    assert.match(calls[0].url, /googleapis/);
    assert.ok(calls[0].body.response_format);
  });

  it("never sends chat to Gemini, even when configured to", () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.GROQ_API_KEY = "q";
    process.env.AI_CHAT_MODELS = "gemini:gemini-3.5-flash-lite";
    assert.ok(getModelChain("chat").length > 0);
    assert.ok(getModelChain("chat").every((m) => m.provider !== "gemini"));
  });

  it("puts Claude first once its key exists", () => {
    process.env.ANTHROPIC_API_KEY = "a";
    process.env.GROQ_API_KEY = "q";
    assert.equal(getModelChain("chat")[0].model, "claude-haiku-5-5");
    assert.equal(getModelChain("quiz")[0].model, "claude-haiku-5-5");
  });

  it("falls back through Claude's SDK errors", async () => {
    process.env.ANTHROPIC_API_KEY = "a";
    process.env.GROQ_API_KEY = "q";
    mockFetch(
      () =>
        Response.json(
          { error: { message: "credit balance is too low" } },
          { status: 400 },
        ),
      () => reply("Hello"),
    );
    assert.equal(await chatWithCourse(chunks, "liver?"), "Hello");
    assert.deepEqual(models(), ["claude-haiku-5-5", "openai/gpt-oss-120b"]);
  });

  it("reads a Claude reply", async () => {
    process.env.ANTHROPIC_API_KEY = "a";
    mockFetch(() =>
      Response.json({
        id: "m",
        type: "message",
        role: "assistant",
        model: "claude-haiku-5-5",
        content: [{ type: "text", text: goodQuiz }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
    );
    assert.equal((await generateQuiz(chunks, 4)).length, 4);
  });

  it("moves to the next model on 429 and leaves the limited one alone", async () => {
    process.env.GROQ_API_KEY = "q";
    mockFetch(
      () =>
        new Response("slow down", {
          status: 429,
          headers: { "retry-after": "30" },
        }),
      () => reply("one"),
      () => reply("two"),
    );
    await chatWithCourse(chunks, "liver?");
    await chatWithCourse(chunks, "liver?");
    assert.deepEqual(models(), [
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "openai/gpt-oss-20b",
    ]);
  });

  it("tries each model once on server errors, network errors and bad JSON", async () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.GROQ_API_KEY = "q";
    mockFetch(
      () => new Response("oops", { status: 500 }),
      () => {
        throw new DOMException("timed out", "TimeoutError");
      },
      () => reply("not json"),
      () => reply(""),
    );
    await assert.rejects(generateQuiz(chunks, 4), AiProviderError);
    assert.equal(new Set(models()).size, 4);
    assert.equal(calls.length, 4);
  });

  it("rejects quizzes whose answer is not an option", async () => {
    process.env.GROQ_API_KEY = "q";
    const bad = [1, 2, 3, 4].map((n) => ({ ...question(n), answer: "Spleen" }));
    mockFetch(
      () => reply(JSON.stringify({ questions: bad })),
      () => reply(goodQuiz),
    );
    assert.equal((await generateQuiz(chunks, 4))[0].answer, "Liver");
    assert.equal(calls.length, 2);
  });

  it("says when to come back once every model is limited", async () => {
    process.env.GROQ_API_KEY = "q";
    const limited = () =>
      new Response("", { status: 429, headers: { "retry-after": "20" } });
    mockFetch(limited, limited, limited);
    await assert.rejects(chatWithCourse(chunks, "liver?"), (error) => {
      assert.ok(error instanceof AiBusyError);
      assert.match(error.message, /(19|20) seconds/);
      return true;
    });
  });

  it("stops at the shared budget before the provider has to refuse", async () => {
    process.env.GROQ_API_KEY = "q";
    process.env.AI_CHAT_MODELS = "groq:openai/gpt-oss-20b";
    const allowed = MODEL_BUDGETS.groq.requestsPerMinute;
    mockFetch(...Array.from({ length: allowed + 1 }, () => () => reply("ok")));
    for (let i = 0; i < allowed; i++) await chatWithCourse(chunks, "liver?");
    await assert.rejects(chatWithCourse(chunks, "liver?"), AiBusyError);
    assert.equal(calls.length, allowed);
  });

  it("tells the assistant what the student has really completed", async () => {
    process.env.GROQ_API_KEY = "q";
    mockFetch(() => reply("ok"));
    await chatWithCourse(
      chunks,
      "Summarise what I've completed",
      [],
      [
        { sectionId: "s1", title: "Kinetics", completed: true },
        { sectionId: "s1", title: "Dosing", completed: false },
      ],
    );
    const prompt = JSON.stringify(calls[0].body);
    assert.match(prompt, /Completed 1 of 2 lessons/);
    assert.match(prompt, /Next unfinished lesson: Dosing/);
    assert.match(prompt, /The liver metabolises drugs/);
  });

  it("opens the conversation with the student and sends the question once", async () => {
    process.env.GROQ_API_KEY = "q";
    mockFetch(() => reply("ok"));
    await chatWithCourse(chunks, "liver?", [
      { role: "assistant", content: "Hi!" },
    ]);
    const sent = calls[0].body.messages as { role: string; content: string }[];
    assert.deepEqual(
      sent.map((m) => m.role),
      ["system", "user"],
    );
    assert.equal(sent[1].content, "liver?");
  });
});
