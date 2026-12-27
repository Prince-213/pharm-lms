import { parseSectionDescription } from "@/lib/curriculum";

const CHUNK_CHARS = 900;
const MAX_RESOURCE_CHARS = 2000;
const MAX_OUTLINE_CHARS = 1200;

export const CHAT_CONTEXT_CHARS = 6000;
export const QUIZ_CONTEXT_CHARS = 8000;

export function cleanText(input: string) {
  return input
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export type CourseContextLesson = {
  title: string;
  content: string | null;
  videoUrl?: string | null;
};

export type CourseContextResource = {
  type: "FILE" | "LINK";
  title: string;
  url: string;
  bodyText?: string | null;
};

export type CourseContextSection = {
  id: string;
  title: string;
  description?: string | null;
  resources?: CourseContextResource[];
  lessons: CourseContextLesson[];
};

/** A short passage of course text. `source` is the lesson or section it is from. */
export type CourseChunk = { sectionId: string; source: string; text: string };

function splitText(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > CHUNK_CHARS) {
    const window = rest.slice(0, CHUNK_CHARS);
    const sentenceEnd = window.lastIndexOf(". ") + 1;
    const wordEnd = window.lastIndexOf(" ");
    const cut =
      sentenceEnd > CHUNK_CHARS / 2
        ? sentenceEnd
        : wordEnd > 0
          ? wordEnd
          : CHUNK_CHARS;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Split all course text into passages, in course order. */
export function buildCourseChunks(
  sections: CourseContextSection[],
): CourseChunk[] {
  const chunks: CourseChunk[] = [];
  for (const section of sections) {
    const add = (source: string, text: string) => {
      for (const part of splitText(cleanText(text))) {
        chunks.push({ sectionId: section.id, source, text: part });
      }
    };

    if (section.description?.trim()) {
      add(
        `Section: ${section.title}`,
        parseSectionDescription(section.description).text,
      );
    }
    for (const resource of section.resources ?? []) {
      add(
        `Resource: ${resource.title}`,
        (resource.bodyText ?? "").slice(0, MAX_RESOURCE_CHARS),
      );
    }
    for (const lesson of section.lessons) {
      const body = cleanText(lesson.content ?? "");
      if (body) {
        add(`Lesson: ${lesson.title}`, body);
      } else if (lesson.videoUrl) {
        add(
          `Lesson: ${lesson.title}`,
          `(Video lesson in "${section.title}"; no written notes.)`,
        );
      }
    }
  }
  return chunks;
}

function renderChunks(all: CourseChunk[], chosen: Set<number>): string {
  const parts: string[] = [];
  let lastSource = "";
  for (const index of [...chosen].sort((a, b) => a - b)) {
    const chunk = all[index];
    parts.push(
      chunk.source === lastSource
        ? chunk.text
        : `[${chunk.source}]\n${chunk.text}`,
    );
    lastSource = chunk.source;
  }
  return parts.join("\n\n");
}

function chunkCost(chunk: CourseChunk) {
  return chunk.text.length + chunk.source.length + 6;
}

export function shuffled<T>(
  items: T[],
  random: () => number = Math.random,
): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Passages spread over every lesson, different each time. */
export function sampleCourseText(
  chunks: CourseChunk[],
  maxChars = QUIZ_CONTEXT_CHARS,
  random: () => number = Math.random,
): string {
  const bySource = new Map<string, number[]>();
  chunks.forEach((chunk, index) => {
    const key = `${chunk.sectionId}|${chunk.source}`;
    bySource.set(key, [...(bySource.get(key) ?? []), index]);
  });
  const groups = shuffled(
    [...bySource.values()].map((group) => shuffled(group, random)),
    random,
  );

  const chosen = new Set<number>();
  let used = 0;
  const rounds = Math.max(0, ...groups.map((g) => g.length));
  for (let round = 0; round < rounds; round++) {
    for (const group of groups) {
      const index = group[round];
      if (index === undefined) continue;
      const cost = chunkCost(chunks[index]);
      if (used + cost > maxChars) continue;
      chosen.add(index);
      used += cost;
    }
  }
  return renderChunks(chunks, chosen);
}

const STOP_WORDS = new Set(
  "about after also and any are because been before being between but can could course did does doing each explain for from give had has have how into its lesson may me more most not now of off one only or other our please section should some such tell than that the their them then there these they this those through too under use used using very was were what when where which while who why will with would you your".split(
    " ",
  ),
);

function toTerms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word))
    .map((word) =>
      word.length > 3 && word.endsWith("s") && !word.endsWith("ss")
        ? word.slice(0, -1)
        : word,
    );
}

/** Passages that best match the question; a spread of the course if none do. */
export function findRelevantText(
  chunks: CourseChunk[],
  question: string,
  maxChars = CHAT_CONTEXT_CHARS,
): string {
  const terms = new Set(toTerms(question));
  const indexed = chunks.map((chunk) => ({
    title: new Set(toTerms(chunk.source)),
    words: toTerms(chunk.text),
  }));

  const scores = chunks.map(() => 0);
  for (const term of terms) {
    const counts = indexed.map(
      ({ title, words }) =>
        Math.min(words.filter((w) => w === term).length, 3) +
        (title.has(term) ? 2 : 0),
    );
    const matches = counts.filter(Boolean).length;
    if (!matches) continue;
    const rarity = Math.log(1 + chunks.length / matches);
    counts.forEach((count, i) => {
      scores[i] += count * rarity;
    });
  }

  const ranked = scores
    .map((score, index) => ({ score, index }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index);
  if (!ranked.length) return sampleCourseText(chunks, maxChars);

  const chosen = new Set<number>();
  let used = 0;
  for (const { index } of ranked) {
    const cost = chunkCost(chunks[index]);
    if (used + cost > maxChars) continue;
    chosen.add(index);
    used += cost;
  }
  return renderChunks(chunks, chosen);
}

/** Titles only, so the assistant can say what the course covers. */
export function buildOutline(chunks: CourseChunk[]): string {
  return [...new Set(chunks.map((c) => c.source))]
    .join("; ")
    .slice(0, MAX_OUTLINE_CHARS);
}
