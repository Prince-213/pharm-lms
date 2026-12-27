import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCourseChunks,
  findRelevantText,
  sampleCourseText,
  shuffled,
} from "@/lib/ai/course-context";

const filler =
  "General background about pharmacy practice and patient care. ".repeat(60);
const chunks = buildCourseChunks([
  {
    id: "s1",
    title: "Basics",
    lessons: Array.from({ length: 12 }, (_, i) => ({
      title: `Background ${i}`,
      content: `<p>${filler}</p>`,
    })),
  },
  {
    id: "s2",
    title: "Late section",
    lessons: [
      {
        title: "Anticoagulants",
        content: "<p>Warfarin inhibits vitamin K epoxide reductase.</p>",
      },
      { title: "Demo", content: null, videoUrl: "https://example.com/v" },
    ],
  },
]);

describe("course text selection", () => {
  it("finds a lesson far beyond the old 12,000 character cut-off", () => {
    const text = findRelevantText(chunks, "How does warfarin work?");
    assert.match(text, /vitamin K epoxide/);
    assert.match(text, /\[Lesson: Anticoagulants\]/);
    assert.doesNotMatch(text, /<p>/);
  });

  it("stays within the size limit", () => {
    assert.ok(
      findRelevantText(chunks, "pharmacy practice", 3000).length <= 3000,
    );
    assert.ok(sampleCourseText(chunks, 5000).length <= 5000);
  });

  it("falls back to a spread of the course when nothing matches", () => {
    assert.ok(findRelevantText(chunks, "zzz").length > 0);
  });

  it("samples from every lesson for quizzes when they fit", () => {
    const text = sampleCourseText(chunks, 16_000);
    for (let i = 0; i < 12; i++) assert.ok(text.includes(`Background ${i}]`));
    assert.match(text, /Anticoagulants/);
  });

  it("shuffles so the first option is not always the right one", () => {
    const options = ["right", "b", "c", "d"];
    const positions = Array.from({ length: 200 }, () =>
      shuffled(options).indexOf("right"),
    );
    assert.equal(new Set(positions).size, 4);
    assert.deepEqual([...shuffled(options)].sort(), [...options].sort());
    assert.equal(options[0], "right");
  });

  it("keeps the section on each passage and handles empty courses", () => {
    assert.ok(chunks.some((c) => c.sectionId === "s2"));
    assert.equal(sampleCourseText([]), "");
  });
});
