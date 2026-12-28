import type { CourseChunk } from "@/lib/ai/course-context";

const MAX_LIST_CHARS = 1500;

/** One lesson of the course, in course order, for the student asking. */
export type LessonProgressItem = {
  sectionId: string;
  title: string;
  completed: boolean;
};

/** What the assistant may say about the student's progress. */
export function describeProgress(lessons: LessonProgressItem[]): string {
  const done = lessons.filter((l) => l.completed);
  const next = lessons.find((l) => !l.completed);

  const titles: string[] = [];
  let used = 0;
  for (const { title } of done) {
    if (used + title.length > MAX_LIST_CHARS) break;
    titles.push(`- ${title}`);
    used += title.length + 3;
  }
  const hidden = done.length - titles.length;

  return [
    `Completed ${done.length} of ${lessons.length} lessons.`,
    ...(titles.length ? ["Completed lessons:", ...titles] : []),
    ...(hidden ? [`- and ${hidden} more`] : []),
    next
      ? `Next unfinished lesson: ${next.title}`
      : "There are no unfinished lessons.",
  ].join("\n");
}

/** Whether the student is asking about what they have done so far. */
export function asksAboutProgress(message: string): boolean {
  return (
    /\b(i|i['’]?ve|my|me)\b/i.test(message) &&
    /\b(complet\w*|finish\w*|progress|done|so far|learn(ed|t)|covered|studied)\b/i.test(
      message,
    )
  );
}

/** Passages from the lessons the student has completed. */
export function completedChunks(
  chunks: CourseChunk[],
  lessons: LessonProgressItem[],
): CourseChunk[] {
  const key = (sectionId: string, source: string) => `${sectionId}|${source}`;
  const done = new Set(
    lessons
      .filter((l) => l.completed)
      .map((l) => key(l.sectionId, `Lesson: ${l.title}`)),
  );
  return chunks.filter((c) => done.has(key(c.sectionId, c.source)));
}
