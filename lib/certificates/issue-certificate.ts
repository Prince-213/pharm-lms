import { EnrollmentStatus } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { getEnrollmentProgressForStudent } from "@/lib/student-course-progress";
import { areAllLessonsCompleted } from "@/lib/student/course-completion";
import { buildCertificateNumber } from "./certificate-number";

/**
 * Idempotent: returns the existing certificate, or issues one when the
 * enrollment is completed and every current lesson is done.
 */
export async function issueCertificateForEnrollment(
  enrollmentId: string,
): Promise<{ certificateNumber: string } | null> {
  const enrollment = await db.enrollment.findUnique({
    where: { id: enrollmentId },
    select: {
      id: true,
      courseId: true,
      studentId: true,
      status: true,
      completedAt: true,
      certificate: { select: { certificateNumber: true } },
    },
  });

  if (
    !enrollment ||
    enrollment.status !== EnrollmentStatus.COMPLETED ||
    !enrollment.completedAt
  ) {
    return null;
  }

  if (enrollment.certificate) {
    return { certificateNumber: enrollment.certificate.certificateNumber };
  }

  const progress = (
    await getEnrollmentProgressForStudent(enrollment.studentId, [
      enrollment.courseId,
    ])
  ).get(enrollment.courseId);
  if (!areAllLessonsCompleted(progress?.completed ?? 0, progress?.total ?? 0)) {
    return null;
  }

  const issuedAt = enrollment.completedAt;
  const certificateNumber = buildCertificateNumber(enrollment.id, issuedAt);

  const created = await db.courseCertificate.create({
    data: {
      enrollmentId: enrollment.id,
      certificateNumber,
      issuedAt,
    },
    select: { certificateNumber: true },
  });

  return { certificateNumber: created.certificateNumber };
}
