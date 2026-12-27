import { pickValidQuestions, type QuizQuestion } from "@/lib/ai/llm";
import { db } from "@/lib/db";

const ATTEMPTS_TO_SCAN = 40;

/**
 * Questions generated earlier for the same course material, for when no model
 * can answer. Prefers ones this student has not seen. Empty if too few exist.
 */
export async function findReusableQuestions(input: {
  courseId: string;
  studentId: string;
  sectionIds: string[] | undefined;
  count: number;
}): Promise<QuizQuestion[]> {
  const scope = (ids: unknown) =>
    Array.isArray(ids) ? [...ids].sort().join(",") : "all";
  const wanted = scope(input.sectionIds);

  const attempts = await db.aIQuizAttempt.findMany({
    where: { courseId: input.courseId },
    orderBy: { createdAt: "desc" },
    take: ATTEMPTS_TO_SCAN,
    select: { studentId: true, promptSource: true, questions: true },
  });

  const seen = new Set<string>();
  const pool = new Map<string, QuizQuestion>();
  for (const attempt of attempts) {
    const source = attempt.promptSource as { sectionIds?: unknown } | null;
    const inScope = scope(source?.sectionIds) === wanted;
    const questions = pickValidQuestions(
      attempt.questions.map((q) => ({
        question: q.question,
        options: q.options,
        answer: q.correctAnswer,
        explanation: q.explanation ?? "",
      })),
    );
    for (const question of questions) {
      if (attempt.studentId === input.studentId) seen.add(question.question);
      if (inScope) pool.set(question.question, question);
    }
  }

  const ranked = [...pool.values()]
    .map((question) => ({
      question,
      order: (seen.has(question.question) ? 1 : 0) + Math.random(),
    }))
    .sort((a, b) => a.order - b.order)
    .map(({ question }) => question);
  return ranked.length >= 3 ? ranked.slice(0, input.count) : [];
}
