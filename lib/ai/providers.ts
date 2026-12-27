import Anthropic from "@anthropic-ai/sdk";
import {
  AiBusyError,
  AiConfigurationError,
  AiProviderError,
} from "@/lib/ai/ai-errors";
import { coolDownModel, describeWait, reserveModel } from "@/lib/ai/ai-limits";
import {
  type AiFeature,
  type AiModel,
  getApiKey,
  getModelChain,
} from "@/lib/ai/ai-models";

const CALL_TIMEOUT_MS = 25_000;
const TOTAL_DEADLINE_MS = 50_000;
/** Not worth starting another model with less time than this. */
const MIN_CALL_MS = 3_000;
const DEFAULT_RATE_LIMIT_WAIT_MS = 60_000;
const BAD_CREDENTIALS_WAIT_MS = 60_000;

const CHAT_COMPLETIONS_URL = {
  groq: "https://api.groq.com/openai/v1/chat/completions",
  gemini:
    "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
};

export type AiRequest = {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  maxTokens: number;
  /** Ask for JSON matching this schema instead of free text. */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
};

type AiReply = { text: string; tokens: number };

type FailureKind = "rate_limit" | "credentials" | "unavailable" | "bad_output";

class ModelCallError extends Error {
  readonly kind: FailureKind;
  readonly retryAfterMs?: number;
  readonly tokens: number;
  constructor(
    kind: FailureKind,
    detail: string,
    options: { retryAfterMs?: number; tokens?: number } = {},
  ) {
    super(detail);
    this.name = "ModelCallError";
    this.kind = kind;
    this.retryAfterMs = options.retryAfterMs;
    this.tokens = options.tokens ?? 0;
  }
}

function parseRetryAfter(value: string | null | undefined) {
  const seconds = Number.parseFloat(value ?? "");
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
}

function httpFailure(
  status: number,
  detail: string,
  retryAfter: string | null | undefined,
) {
  if (status === 429) {
    return new ModelCallError("rate_limit", detail, {
      retryAfterMs: parseRetryAfter(retryAfter),
    });
  }
  const noAccess =
    [401, 402, 403, 404].includes(status) ||
    /credit balance|api key not valid/i.test(detail);
  return new ModelCallError(noAccess ? "credentials" : "unavailable", detail);
}

function reasoningOptions({ provider, model }: AiModel) {
  if (provider === "gemini") return { reasoning_effort: "low" };
  if (model.startsWith("openai/gpt-oss")) {
    return { reasoning_effort: "low", include_reasoning: false };
  }
  if (model.startsWith("qwen/")) return { reasoning_effort: "none" };
  return {};
}

/** Groq and Gemini both speak the OpenAI chat-completions format. */
async function callOpenAiCompatible(
  target: AiModel & { provider: "groq" | "gemini" },
  request: AiRequest,
  timeoutMs: number,
): Promise<AiReply> {
  const { provider, model } = target;
  let res: Response;
  let raw: string;
  try {
    res = await fetch(CHAT_COMPLETIONS_URL[provider], {
      method: "POST",
      headers: {
        Authorization: `Bearer ${getApiKey(provider)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: request.system },
          ...request.messages,
        ],
        [provider === "groq" ? "max_completion_tokens" : "max_tokens"]:
          request.maxTokens,
        ...reasoningOptions(target),
        ...(request.jsonSchema
          ? {
              response_format: {
                type: "json_schema",
                json_schema: { ...request.jsonSchema, strict: true },
              },
            }
          : {}),
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    raw = await res.text();
  } catch (error) {
    throw new ModelCallError(
      "unavailable",
      error instanceof Error ? error.name : "network error",
    );
  }

  if (!res.ok) {
    throw httpFailure(
      res.status,
      `HTTP ${res.status}: ${raw.slice(0, 300)}`,
      res.headers.get("retry-after"),
    );
  }

  let body: {
    choices?: {
      message?: { content?: string | null };
      finish_reason?: string;
    }[];
    usage?: { total_tokens?: number };
  };
  try {
    body = JSON.parse(raw);
  } catch {
    throw new ModelCallError("bad_output", "response was not JSON");
  }

  const tokens = body.usage?.total_tokens ?? 0;
  const text = body.choices?.[0]?.message?.content?.trim() ?? "";
  if (!text) {
    throw new ModelCallError(
      "bad_output",
      `empty reply (${body.choices?.[0]?.finish_reason ?? "no reason"})`,
      { tokens },
    );
  }
  return { text, tokens };
}

async function callAnthropic(
  target: AiModel,
  request: AiRequest,
  timeoutMs: number,
): Promise<AiReply> {
  const client = new Anthropic({
    apiKey: getApiKey("anthropic"),
    timeout: timeoutMs,
    // The provider chain is our retry.
    maxRetries: 0,
  });

  let response: Anthropic.Message;
  try {
    response = await client.messages.create({
      model: target.model,
      max_tokens: request.maxTokens,
      system: request.system,
      messages: request.messages,
      output_config: {
        effort: "low",
        ...(request.jsonSchema
          ? {
              format: {
                type: "json_schema" as const,
                schema: request.jsonSchema.schema,
              },
            }
          : {}),
      },
    });
  } catch (error) {
    if (error instanceof Anthropic.APIError && error.status) {
      throw httpFailure(
        error.status,
        error.message.slice(0, 300),
        error.headers?.get("retry-after"),
      );
    }
    throw new ModelCallError(
      "unavailable",
      error instanceof Error ? error.name : "network error",
    );
  }

  const tokens = response.usage.input_tokens + response.usage.output_tokens;
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  const usable =
    response.stop_reason === "end_turn" ||
    (response.stop_reason === "max_tokens" && !request.jsonSchema);
  if (!text || !usable) {
    throw new ModelCallError(
      "bad_output",
      `unusable reply (${response.stop_reason})`,
      { tokens },
    );
  }
  return { text, tokens };
}

function callModel(target: AiModel, request: AiRequest, timeoutMs: number) {
  const { provider, model } = target;
  return provider === "anthropic"
    ? callAnthropic(target, request, timeoutMs)
    : callOpenAiCompatible({ provider, model }, request, timeoutMs);
}

function estimateTokens(request: AiRequest) {
  const characters = request.messages.reduce(
    (sum, m) => sum + m.content.length,
    request.system.length,
  );
  return Math.ceil(characters / 4 + request.maxTokens / 3);
}

/** Never logs prompts, replies or student messages. */
function logCall(data: Record<string, unknown>) {
  console.log("[ai]", JSON.stringify(data));
}

/**
 * Try each configured model once, in order, until `parse` accepts a reply.
 * `parse` should throw when the reply is unusable.
 */
export async function runAi<T>(
  feature: AiFeature,
  request: AiRequest,
  parse: (text: string) => T,
): Promise<T> {
  const chain = getModelChain(feature);
  if (!chain.length) {
    console.error(
      `[ai] No provider configured for ${feature}. Set GROQ_API_KEY, GEMINI_API_KEY (quiz only) or ANTHROPIC_API_KEY.`,
    );
    throw new AiConfigurationError();
  }

  const deadline = Date.now() + TOTAL_DEADLINE_MS;
  const estimate = estimateTokens(request);
  let soonest = Number.POSITIVE_INFINITY;
  let onlyCapacityProblems = true;

  for (const target of chain) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_CALL_MS) {
      onlyCapacityProblems = false;
      break;
    }

    const label = `${target.provider}:${target.model}`;
    const reservation = await reserveModel(target, estimate);
    if (!reservation.ok) {
      soonest = Math.min(soonest, reservation.resetAt);
      logCall({ feature, model: label, status: "skipped_at_limit" });
      continue;
    }

    const startedAt = Date.now();
    try {
      const reply = await callModel(
        target,
        request,
        Math.min(CALL_TIMEOUT_MS, remaining),
      );
      let result: T;
      try {
        result = parse(reply.text);
      } catch (error) {
        throw new ModelCallError(
          "bad_output",
          error instanceof Error ? error.message : "reply rejected",
          { tokens: reply.tokens },
        );
      }
      await reservation.settle(reply.tokens || estimate);
      logCall({
        feature,
        model: label,
        status: "ok",
        ms: Date.now() - startedAt,
        tokens: reply.tokens,
      });
      return result;
    } catch (error) {
      if (!(error instanceof ModelCallError)) throw error;
      await reservation.settle(error.tokens);
      logCall({
        feature,
        model: label,
        status: error.kind,
        ms: Date.now() - startedAt,
        detail: error.message,
      });

      if (error.kind === "rate_limit") {
        const until = await coolDownModel(
          target,
          error.retryAfterMs ?? DEFAULT_RATE_LIMIT_WAIT_MS,
        );
        soonest = Math.min(soonest, until);
      } else {
        onlyCapacityProblems = false;
        if (error.kind === "credentials") {
          console.error(
            `[ai] ${label} refused our credentials, credit or model name. Check its API key and settings.`,
          );
          await coolDownModel(target, BAD_CREDENTIALS_WAIT_MS);
        }
      }
    }
  }

  if (onlyCapacityProblems) {
    throw new AiBusyError(
      `The AI assistant is busy right now. Try again in ${describeWait(soonest)}.`,
      soonest,
    );
  }
  throw new AiProviderError();
}
