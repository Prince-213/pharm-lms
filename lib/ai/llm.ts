import {
  AiConfigurationError,
  AiProviderError,
} from "@/lib/ai/ai-errors";

const apiKey = process.env.GROQ_API_KEY?.trim() || "";
/** Free-tier default on Groq (OpenAI-compatible). Override with GROQ_MODEL. */
const model = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b";
const GROQ_CHAT_URL = "https://api.groq.com/openai/v1/chat/completions";

function aiLog(action: string, data: unknown) {
  const timestamp = new Date().toISOString();
  console.log(
    `[AI-LOG][${timestamp}] ${action}:`,
    JSON.stringify(data, null, 2),
  );
}

type QuizQuestion = {
  question: string;
  options: string[];
  answer: string;
  explanation: string;
};

type ChatTurn = { role: "user" | "assistant"; content: string };

type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

const MAX_CONTEXT_CHARS = 12000;

function cleanText(input: string) {
  return input.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function truncateContext(input: string) {
  const cleaned = cleanText(input);
  if (cleaned.length <= MAX_CONTEXT_CHARS) return cleaned;
  return `${cleaned.slice(0, MAX_CONTEXT_CHARS)} ...`;
}

function extractJsonArray(raw: string) {
  const trimmed = raw.trim();
  if (!trimmed) return "[]";
  if (trimmed.startsWith("[")) return trimmed;
  const start = trimmed.indexOf("[");
  const end = trimmed.lastIndexOf("]");
  if (start >= 0 && end > start) {
    return trimmed.slice(start, end + 1);
  }
  return "[]";
}

/** Reject letter-only options like "A"/"B" — answers must be full text. */
function isLetterOnlyOption(option: string) {
  return /^[A-Da-d]$/.test(option.trim());
}

function isQuizQuestion(value: unknown): value is QuizQuestion {
  if (!value || typeof value !== "object") return false;
  const q = value as {
    question?: unknown;
    options?: unknown;
    answer?: unknown;
    explanation?: unknown;
  };
  if (
    typeof q.question !== "string" ||
    !Array.isArray(q.options) ||
    q.options.length < 2 ||
    !q.options.every((o) => typeof o === "string") ||
    typeof q.answer !== "string" ||
    typeof q.explanation !== "string"
  ) {
    return false;
  }
  const options = q.options.map((o) => (o as string).trim()).filter(Boolean);
  if (options.length < 2) return false;
  if (options.some(isLetterOnlyOption)) return false;
  const answer = q.answer.trim();
  if (!answer || isLetterOnlyOption(answer)) return false;
  if (!options.includes(answer)) return false;
  return true;
}

function normalizeQuizQuestion(q: QuizQuestion): QuizQuestion {
  const options = q.options.map((o) => o.trim()).filter(Boolean);
  return {
    question: q.question.trim(),
    options,
    answer: q.answer.trim(),
    explanation: q.explanation.trim(),
  };
}

function assertApiKey() {
  if (!apiKey) {
    aiLog("AI_DISABLED", { reason: "GROQ_API_KEY is missing" });
    throw new AiConfigurationError();
  }
}

function sanitizeProviderError(status: number | null, body: string): string {
  const msg = body.slice(0, 300);
  if (status === 401 || /invalid.*api.?key|unauthorized|authentication/i.test(msg)) {
    return "AI service authentication failed. Check GROQ_API_KEY.";
  }
  if (status === 429 || /rate limit|too many requests/i.test(msg)) {
    return "AI service is rate-limited. Please wait a moment and try again.";
  }
  if (status === 402 || /quota|billing|payment/i.test(msg)) {
    return "AI quota exceeded. Check your Groq free-tier limits or upgrade.";
  }
  if (status === 404 || /model.*not.*found|does not exist/i.test(msg)) {
    return "Configured AI model is unavailable. Update GROQ_MODEL.";
  }
  return "AI service is temporarily unavailable. Please try again.";
}

async function groqChatCompletion(opts: {
  messages: ChatMessage[];
  temperature: number;
  maxTokens: number;
}): Promise<string> {
  assertApiKey();

  const res = await fetch(GROQ_CHAT_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: opts.messages,
      temperature: opts.temperature,
      max_tokens: opts.maxTokens,
    }),
  });

  const rawBody = await res.text();
  if (!res.ok) {
    aiLog("GROQ_HTTP_ERROR", {
      status: res.status,
      body: rawBody.slice(0, 400),
      model,
    });
    throw new AiProviderError(sanitizeProviderError(res.status, rawBody));
  }

  let parsed: {
    choices?: Array<{ message?: { content?: string | null } }>;
  };
  try {
    parsed = JSON.parse(rawBody) as typeof parsed;
  } catch {
    throw new AiProviderError("AI returned an invalid response.");
  }

  const content = parsed.choices?.[0]?.message?.content?.trim() ?? "";
  return content;
}

export async function generateSectionQuiz(
  sectionContext: string,
  questionCount = 5,
) {
  const safeCount = Math.max(3, Math.min(12, questionCount));
  const safeContext = truncateContext(sectionContext);
  if (!safeContext.trim()) {
    throw new AiProviderError("No course content available for quiz generation.");
  }

  assertApiKey();

  const prompt = `
[SYSTEM]
You are a Pharmacy School Professor. Generate challenging multiple-choice questions (MCQs) strictly from the teaching content below.

[INSTRUCTIONS]
1. Generate ${safeCount} unique MCQs about pharmacy and course subject matter.
2. Each question must test understanding of concepts in the lesson/resource text — not filenames, uploads, LMS mechanics, or metadata.
3. Never ask about file names, resource titles as labels, section order, or platform details.
4. Provide exactly 4 distinct options per question. Each option MUST be the full answer text (a phrase or sentence), NEVER a single letter like A/B/C/D.
5. The "answer" field MUST be an exact copy of one of the option strings (full text), not a letter label.
6. Return ONLY a valid JSON array. No markdown fences or commentary.

[FORMAT]
[
  {
    "question": "Which organ is the primary site of first-pass metabolism for many oral drugs?",
    "options": [
      "Liver",
      "Kidney",
      "Small intestine lumen only",
      "Lungs"
    ],
    "answer": "Liver",
    "explanation": "Hepatic first-pass metabolism reduces bioavailability of many oral drugs."
  }
]

[LESSON CONTENT]
${safeContext}
`;

  aiLog("QUIZ_GEN_START", {
    questionCount: safeCount,
    contextLength: safeContext.length,
    model,
  });

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await groqChatCompletion({
        messages: [{ role: "user", content: prompt }],
        temperature: attempt === 0 ? 0.7 : 0.4,
        maxTokens: 1800,
      });

      const jsonStr = extractJsonArray(raw || "[]");
      const parsed = JSON.parse(jsonStr) as unknown;

      if (!Array.isArray(parsed)) {
        throw new AiProviderError("AI returned invalid quiz format.");
      }

      const valid = parsed
        .filter(isQuizQuestion)
        .map(normalizeQuizQuestion)
        .slice(0, safeCount);
      if (valid.length >= 2) {
        aiLog("QUIZ_GEN_SUCCESS", { validCount: valid.length, attempt });
        return valid;
      }

      lastError = new AiProviderError("AI returned too few valid questions.");
    } catch (err) {
      lastError = err;
      aiLog("QUIZ_GEN_ATTEMPT_FAILED", {
        attempt,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (lastError instanceof AiConfigurationError) throw lastError;
  if (lastError instanceof AiProviderError) throw lastError;
  throw new AiProviderError(
    lastError instanceof Error
      ? lastError.message
      : "AI service is temporarily unavailable. Please try again.",
  );
}

export async function chatWithCourseContext(
  sectionContext: string,
  message: string,
  history: ChatTurn[] = [],
) {
  const safeContext = truncateContext(sectionContext);
  const safeMessage = message.trim().slice(0, 1500);
  const safeHistory = history
    .slice(-10)
    .map((t) => ({ role: t.role, content: t.content.trim().slice(0, 1000) }))
    .filter((t) => t.content.length > 0);

  if (!safeMessage) {
    return "Please share a question about the course and I will help.";
  }

  if (!safeContext.trim()) {
    throw new AiProviderError("No course content available for this assistant.");
  }

  assertApiKey();
  aiLog("CHAT_START", {
    messageLength: safeMessage.length,
    historyLength: safeHistory.length,
    model,
  });

  try {
    const reply = await groqChatCompletion({
      temperature: 0.5,
      maxTokens: 800,
      messages: [
        {
          role: "system",
          content:
            "You are a professional Pharmacy Education Assistant. Answer using only the provided course teaching content. Focus on pharmacy and subject-matter concepts. Never ask about or emphasize filenames, upload metadata, or LMS mechanics. If the answer is not in the context, say so clearly.",
        },
        {
          role: "system",
          content: `COURSE CONTEXT:\n---\n${safeContext}\n---`,
        },
        ...safeHistory.map((t) => ({
          role: t.role as "user" | "assistant",
          content: t.content,
        })),
        { role: "user", content: safeMessage },
      ],
    });

    if (!reply) {
      throw new AiProviderError("AI returned an empty response.");
    }

    aiLog("CHAT_SUCCESS", { replyLength: reply.length });
    return reply;
  } catch (err) {
    aiLog("CHAT_FAILURE", {
      error: err instanceof Error ? err.message : String(err),
    });
    if (err instanceof AiConfigurationError || err instanceof AiProviderError) {
      throw err;
    }
    throw new AiProviderError(
      err instanceof Error
        ? err.message
        : "AI service is temporarily unavailable. Please try again.",
    );
  }
}

export function gradeQuiz(questions: QuizQuestion[], answers: string[]) {
  const reviews = questions.map((question, index) => {
    const userAnswer = answers[index] ?? "";
    const isCorrect =
      userAnswer.trim().toLowerCase() === question.answer.trim().toLowerCase();
    return {
      question: question.question,
      userAnswer,
      correctAnswer: question.answer,
      explanation: question.explanation,
      isCorrect,
    };
  });

  const score = reviews.length
    ? (reviews.filter((review) => review.isCorrect).length / reviews.length) *
      100
    : 0;

  return { score, reviews };
}
