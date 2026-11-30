"use client";

import { CertificateQr } from "@/components/student/certificate-qr";
import type { CertificatePayload } from "@/lib/certificates/get-certificate-payload";

function formatCompletionDate(date: Date): string {
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function CourseCertificateDocument({
  data,
  verifyBaseUrl,
}: {
  data: CertificatePayload;
  /** Absolute site origin (no trailing slash), e.g. https://edge.pharmanalytics.org */
  verifyBaseUrl: string;
}) {
  const completedLabel = formatCompletionDate(data.completedAt);
  const verifyUrl = `${verifyBaseUrl.replace(/\/$/, "")}/validate?id=${encodeURIComponent(data.certificateNumber)}`;

  return (
    <article
      id="course-certificate"
      className="certificate-sheet relative mx-auto w-full max-w-[1056px] overflow-hidden rounded-2xl border-[6px] border-[#00005c] bg-[#fafafb] text-[#0a0a14] shadow-[0_24px_60px_rgba(0,0,60,0.18)] max-sm:aspect-[297/210] max-sm:min-h-[32rem] max-sm:w-[1056px] max-sm:max-w-none sm:aspect-[297/210]"
      aria-label="Certificate of completion"
    >
      <div className="pointer-events-none absolute inset-3 rounded-xl border border-[#000080]/25 sm:inset-4" />

      <div className="relative box-border flex min-h-[32rem] flex-col px-6 py-6 sm:min-h-0 sm:h-full sm:px-14 sm:py-10">
        {/* Seal */}
        <div className="flex shrink-0 flex-col items-center text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-full border-[3px] border-[#00bfff] bg-white shadow-sm sm:h-20 sm:w-20">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/pharm_logo.webp"
              alt=""
              className="h-10 w-10 object-contain sm:h-12 sm:w-12"
            />
          </div>
          <p className="mt-3 text-[10px] font-bold uppercase tracking-[0.22em] text-[#00799c] sm:text-xs">
            Professional certification
          </p>
        </div>

        {/* Hero */}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-2 py-4 text-center sm:px-8 sm:py-2">
          <h1 className="w-full max-w-3xl break-words text-2xl font-bold leading-tight tracking-tight text-[#00005c] sm:text-4xl md:text-5xl">
            {data.courseTitle}
          </h1>

          <p className="mt-5 text-[10px] font-bold uppercase tracking-[0.2em] text-[#6b7280] sm:mt-6 sm:text-xs">
            Issued to
          </p>
          <p className="mt-1.5 w-full break-words text-xl font-bold text-[#0a0a14] sm:text-3xl">
            {data.studentName}
          </p>

          <p className="mt-4 max-w-2xl text-xs leading-relaxed text-[#4a4a5a] sm:mt-5 sm:text-sm">
            This certifies successful completion of{" "}
            <span className="font-semibold text-[#00005c]">
              {data.hoursLabel}
            </span>{" "}
            of coursework on PharmEdge, demonstrating the competencies covered
            in this program.
          </p>
        </div>

        {/* Footer */}
        <footer className="grid shrink-0 grid-cols-1 items-end gap-5 border-t border-[#000080]/15 pt-4 sm:grid-cols-3 sm:gap-6 sm:pt-6">
          <div className="text-center sm:text-left">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/assets/certificate_signature.png"
              alt="Signature"
              className="mx-auto mb-1 h-10 w-auto max-w-[8rem] object-contain sm:mx-0 sm:h-12 sm:max-w-[10rem]"
              crossOrigin="anonymous"
            />
            <div className="mx-auto mt-1 h-px w-28 bg-[#00005c] sm:mx-0 sm:w-36" />
            <p className="mt-1.5 text-[10px] font-medium text-[#6b7280] sm:text-xs">
              Founders, PharmEdge
            </p>
          </div>

          <div className="flex flex-col items-center justify-end text-center">
            <div className="flex items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/pharm_logo.webp"
                alt=""
                className="h-7 w-7 object-contain"
              />
              <span className="text-sm font-bold tracking-tight text-[#00005c] sm:text-base">
                PharmEdge
              </span>
            </div>
            <p className="mt-1 text-[10px] text-[#6b7280]">
              edge.pharmanalytics.org
            </p>
          </div>

          <div className="flex flex-col items-center gap-2 sm:items-end">
            <CertificateQr value={verifyUrl} size={88} />
            <p className="text-center text-[10px] leading-snug text-[#4a4a5a] sm:text-right sm:text-xs">
              Issued: {completedLabel}
              <br />
              <span className="font-mono font-semibold text-[#00005c]">
                ID: {data.certificateNumber}
              </span>
            </p>
          </div>
        </footer>
      </div>
    </article>
  );
}
