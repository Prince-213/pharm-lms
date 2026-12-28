import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  asksAboutProgress,
  completedChunks,
  describeProgress,
} from "@/lib/ai/course-progress";

const lessons = [
  { sectionId: "s1", title: "Why Data Matters", completed: true },
  { sectionId: "s1", title: "Career Tracks", completed: false },
  { sectionId: "s2", title: "Why Data Matters", completed: false },
];

describe("assistant progress", () => {
  it("lists only completed lessons and the next one", () => {
    const text = describeProgress(lessons);
    assert.match(text, /Completed 1 of 3 lessons/);
    assert.match(text, /- Why Data Matters/);
    assert.doesNotMatch(text, /- Career Tracks/);
    assert.match(text, /Next unfinished lesson: Career Tracks/);
  });

  it("handles a student who has finished nothing or everything", () => {
    const set = (completed: boolean) =>
      lessons.map((l) => ({ ...l, completed }));
    assert.doesNotMatch(describeProgress(set(false)), /Completed lessons:/);
    assert.match(describeProgress(set(true)), /no unfinished lessons/);
  });

  it("recognises questions about the student's own progress", () => {
    assert.ok(
      asksAboutProgress("give me a summary of the modules i've completed"),
    );
    assert.ok(asksAboutProgress("What have I learned so far?"));
    assert.ok(!asksAboutProgress("What is a complete blood count?"));
  });

  it("picks passages by section as well as title", () => {
    const chunk = (sectionId: string) => ({
      sectionId,
      source: "Lesson: Why Data Matters",
      text: "x",
    });
    assert.deepEqual(completedChunks([chunk("s1"), chunk("s2")], lessons), [
      chunk("s1"),
    ]);
  });
});
