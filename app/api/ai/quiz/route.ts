import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { UserRole } from "@/generated/prisma/enums";
import { aiErrorResponse } from "@/lib/ai/ai-error-response";
import { acquireStudentSlot } from "@/lib/ai/ai-limits";
import { shuffled } from "@/lib/ai/course-context";
import { generateQuiz, type QuizQuestion } from "@/lib/ai/llm";
import { loadCourseChunks } from "@/lib/ai/load-course-ai-context";
import { findReusableQuestions } from "@/lib/ai/reuse-quiz";
import { db } from "@/lib/db";
import { studentMayAccessCourseContent } from "@/lib/payments/student-course-access";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";

const schema = z.object({
  courseId: z.string().cuid(),
  sectionId: z.string().cuid().optional(),
  source: z.enum(["section", "course", "completed"]).default("course"),
  questionCount: z.number().int().min(3).max(12).default(4),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user || session.user.role !== UserRole.STUDENT) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limit = await checkRateLimit(`ai:quiz:req:${session.user.id}`, {
    limit: 20,
    windowMs: 60_000,
  });
  if (!limit.allowed) return rateLimitResponse(limit.resetAt);

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid quiz request." },
      { status: 400 },
    );
  }

  const enrollment = await db.enrollment.findUnique({
    where: {
      courseId_studentId: {
        courseId: parsed.data.courseId,
        studentId: session.user.id,
      },
    },
    select: { id: true },
  });
  if (!enrollment) {
    return NextResponse.json(
      { error: "Enroll in this course to generate a quiz." },
      { status: 403 },
    );
  }

  if (
    !(await studentMayAccessCourseContent(
      session.user.id,
      parsed.data.courseId,
    ))
  ) {
    return NextResponse.json(
      { error: "Complete payment to generate a quiz." },
      { status: 403 },
    );
  }

  let sectionIds: string[] | undefined;
  if (parsed.data.source === "section") {
    if (!parsed.data.sectionId) {
      return NextResponse.json(
        { error: "sectionId is required for section mode." },
        { status: 400 },
      );
    }
    sectionIds = [parsed.data.sectionId];
  } else if (parsed.data.source === "completed") {
    const completed = await db.lessonProgress.findMany({
      where: {
        studentId: session.user.id,
        completed: true,
        lesson: { section: { courseId: parsed.data.courseId } },
      },
      select: { lesson: { select: { sectionId: true } } },
    });
    sectionIds = [...new Set(completed.map((c) => c.lesson.sectionId))];
    if (!sectionIds.length) {
      return NextResponse.json(
        {
          error:
            "Complete at least one lesson to generate a personalized quiz.",
        },
        { status: 400 },
      );
    }
  }

  const slot = await acquireStudentSlot("quiz", session.user.id);
  if (!slot.ok) return rateLimitResponse(slot.resetAt, slot.message);

  try {
    const chunks = await loadCourseChunks(parsed.data.courseId, sectionIds);
    if (!chunks.length) {
      await slot.refund();
      return NextResponse.json(
        { error: "No lesson content found for quiz generation." },
        { status: 400 },
      );
    }

    let questions: QuizQuestion[];
    let reused = false;
    try {
      questions = await generateQuiz(chunks, parsed.data.questionCount);
    } catch (err) {
      questions = await findReusableQuestions({
        courseId: parsed.data.courseId,
        studentId: session.user.id,
        sectionIds,
        count: parsed.data.questionCount,
      });
      if (!questions.length) throw err;
      reused = true;
    }

    const attempt = await db.aIQuizAttempt.create({
      data: {
        studentId: session.user.id,
        courseId: parsed.data.courseId,
        sectionId:
          parsed.data.source === "section"
            ? (parsed.data.sectionId ?? null)
            : null,
        promptSource: {
          source: parsed.data.source,
          sectionIds: sectionIds ?? "all",
          reused,
        },
        questions: {
          create: questions.map((question) => ({
            question: question.question,
            // Models tend to list the correct answer first.
            options: shuffled(question.options),
            correctAnswer: question.answer,
            explanation: question.explanation,
          })),
        },
      },
      // Answers stay on the server until the quiz is graded.
      select: {
        id: true,
        questions: { select: { id: true, question: true, options: true } },
      },
    });

    // Same order as the grading route, which matches answers by position.
    attempt.questions.sort((a, b) => a.id.localeCompare(b.id));
    return NextResponse.json(attempt, { status: 201 });
  } catch (err) {
    await slot.refund();
    return aiErrorResponse(
      err,
      "Quiz generation is temporarily unavailable. Please try again.",
    );
  } finally {
    await slot.release();
  }
}
