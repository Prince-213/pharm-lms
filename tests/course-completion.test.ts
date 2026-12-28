import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { areAllLessonsCompleted } from "@/lib/student/course-completion";

describe("areAllLessonsCompleted", () => {
  it("is false when only some lessons are done", () => {
    assert.equal(areAllLessonsCompleted(1, 25), false);
  });

  it("is false when progress merely rounds up to 100%", () => {
    assert.equal(areAllLessonsCompleted(199, 200), false);
  });

  it("is false for a course without lessons", () => {
    assert.equal(areAllLessonsCompleted(0, 0), false);
  });

  it("is true when every lesson is done", () => {
    assert.equal(areAllLessonsCompleted(25, 25), true);
  });
});
