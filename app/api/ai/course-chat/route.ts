import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { UserRole } from "@/generated/prisma/enums";
import { aiErrorResponse } from "@/lib/ai/ai-error-response";
import { acquireStudentSlot } from "@/lib/ai/ai-limits";
import { chatWithCourse } from "@/lib/ai/llm";
import { loadCourseChunks } from "@/lib/ai/load-course-ai-context";
import { db } from "@/lib/db";
import { studentMayAccessCourseContent } from "@/lib/payments/student-course-access";
import { checkRateLimit, rateLimitResponse } from "@/lib/rate-limit";

const schema = z.object({
  courseId: z.string().cuid(),
  message: z.string().trim().min(1).max(1200),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        // Our own replies come back here and can be long; the prompt trims them.
        content: z.string().max(12_000),
      }),
    )
    .max(12)
    .optional(),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user || session.user.role !== UserRole.STUDENT) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const limit = await checkRateLimit(`ai:chat:req:${session.user.id}`, {
    limit: 30,
    windowMs: 60_000,
  });
  if (!limit.allowed) return rateLimitResponse(limit.resetAt);

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a question of up to 1,200 characters." },
      { status: 400 },
    );
  }

  const { courseId, message, history = [] } = parsed.data;

  const enrollment = await db.enrollment.findUnique({
    where: { courseId_studentId: { courseId, studentId: session.user.id } },
    select: { id: true },
  });
  if (!enrollment) {
    return NextResponse.json(
      { error: "Enroll in this course to use the assistant." },
      { status: 403 },
    );
  }

  if (!(await studentMayAccessCourseContent(session.user.id, courseId))) {
    return NextResponse.json(
      { error: "Complete payment to use the course assistant." },
      { status: 403 },
    );
  }

  const slot = await acquireStudentSlot("chat", session.user.id);
  if (!slot.ok) return rateLimitResponse(slot.resetAt, slot.message);

  try {
    const [chunks, sections] = await Promise.all([
      loadCourseChunks(courseId),
      db.courseSection.findMany({
        where: { courseId },
        orderBy: { position: "asc" },
        select: {
          id: true,
          lessons: {
            orderBy: { position: "asc" },
            select: {
              title: true,
              progresses: {
                where: { studentId: session.user.id, completed: true },
                select: { id: true },
              },
            },
          },
        },
      }),
    ]);
    if (!chunks.length) {
      await slot.refund();
      return NextResponse.json(
        { error: "This course has no lesson content for the assistant yet." },
        { status: 400 },
      );
    }
    const lessons = sections.flatMap((section) =>
      section.lessons.map((lesson) => ({
        sectionId: section.id,
        title: lesson.title,
        completed: lesson.progresses.length > 0,
      })),
    );
    const reply = await chatWithCourse(chunks, message, history, lessons);
    return NextResponse.json({ reply }, { status: 200 });
  } catch (err) {
    await slot.refund();
    return aiErrorResponse(
      err,
      "Could not reach the course assistant. Try again shortly.",
    );
  } finally {
    await slot.release();
  }
}
