import { storeGet, storeSet } from "@/lib/ai/ai-store";
import {
  buildCourseChunks,
  type CourseChunk,
  type CourseContextSection,
} from "@/lib/ai/course-context";
import { enrichResourceForAi } from "@/lib/ai/resource-ingest";
import { parseSectionDescription } from "@/lib/curriculum";
import { db } from "@/lib/db";

const CACHE_TTL_MS = 10 * 60_000;
/** Upstash rejects very large values; such courses are rebuilt each time. */
const MAX_CACHE_CHARS = 400_000;

async function buildChunks(courseId: string): Promise<CourseChunk[]> {
  const sections = await db.courseSection.findMany({
    where: { courseId },
    select: {
      id: true,
      title: true,
      description: true,
      lessons: {
        select: { title: true, content: true, videoUrl: true },
        orderBy: { position: "asc" },
      },
    },
    orderBy: { position: "asc" },
  });

  const withResources: CourseContextSection[] = await Promise.all(
    sections.map(async (section) => ({
      ...section,
      resources: await Promise.all(
        parseSectionDescription(section.description)
          .resources.slice(0, 8)
          .map((r) =>
            enrichResourceForAi({
              type: r.type,
              title: r.title,
              url: r.url,
              mimeType: r.mimeType,
            }),
          ),
      ),
    })),
  );
  return buildCourseChunks(withResources);
}

/** Course text for the AI features, cached briefly. Empty when there is none. */
export async function loadCourseChunks(
  courseId: string,
  sectionIds?: string[],
): Promise<CourseChunk[]> {
  const cacheKey = `ai:course-text:v1:${courseId}`;
  let chunks = await storeGet<CourseChunk[]>(cacheKey);
  if (!chunks) {
    chunks = await buildChunks(courseId);
    const size = chunks.reduce((n, c) => n + c.text.length + 80, 0);
    if (chunks.length && size <= MAX_CACHE_CHARS) {
      await storeSet(cacheKey, chunks, CACHE_TTL_MS);
    }
  }
  return sectionIds
    ? chunks.filter((c) => sectionIds.includes(c.sectionId))
    : chunks;
}
