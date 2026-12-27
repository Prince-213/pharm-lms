export type AiFeature = "quiz" | "chat";
export type AiProvider = "groq" | "gemini" | "anthropic";
export type AiModel = { provider: AiProvider; model: string };

const API_KEY_ENV: Record<AiProvider, string> = {
  groq: "GROQ_API_KEY",
  gemini: "GEMINI_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
};

const DEFAULT_MODELS: Record<AiFeature, string> = {
  quiz: "anthropic:claude-haiku-5-5,gemini:gemini-3.5-flash-lite,groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b,groq:qwen/qwen3.8-27b",
  chat: "anthropic:claude-haiku-5-5,groq:openai/gpt-oss-120b,groq:openai/gpt-oss-20b,groq:qwen/qwen3.8-27b",
};

const OVERRIDE_ENV: Record<AiFeature, string> = {
  quiz: "AI_QUIZ_MODELS",
  chat: "AI_CHAT_MODELS",
};

export function getApiKey(provider: AiProvider): string {
  return process.env[API_KEY_ENV[provider]]?.trim() ?? "";
}

function parseModels(list: string, feature: AiFeature): AiModel[] {
  const models: AiModel[] = [];
  for (const entry of list.split(",")) {
    const value = entry.trim();
    if (!value) continue;
    const separator = value.indexOf(":");
    const provider = value.slice(0, separator);
    const model = value.slice(separator + 1).trim();
    if (separator < 1 || !model || !(provider in API_KEY_ENV)) {
      console.warn(`[ai] Ignoring invalid model entry "${value}"`);
      continue;
    }
    // Google may use free-tier content to improve its products, so student
    // messages must never be sent there, whatever the configuration says.
    if (feature === "chat" && provider === "gemini") {
      console.warn("[ai] Gemini is not allowed for student chat; ignoring it");
      continue;
    }
    models.push({ provider: provider as AiProvider, model });
  }
  return models;
}

/** Models to try, in order. Providers without an API key are left out. */
export function getModelChain(feature: AiFeature): AiModel[] {
  const override = process.env[OVERRIDE_ENV[feature]]?.trim();
  const custom = override ? parseModels(override, feature) : [];
  const models = custom.length
    ? custom
    : parseModels(DEFAULT_MODELS[feature], feature);
  return models.filter((m) => getApiKey(m.provider));
}
