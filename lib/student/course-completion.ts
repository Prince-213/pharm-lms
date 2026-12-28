/**
 * A course is complete only when every lesson currently in it is done.
 * Compares counts rather than the rounded percentage, which reads 100% early
 * on long courses (e.g. 199 of 200 lessons).
 */
export function areAllLessonsCompleted(
  completedLessons: number,
  totalLessons: number,
): boolean {
  return totalLessons > 0 && completedLessons >= totalLessons;
}
