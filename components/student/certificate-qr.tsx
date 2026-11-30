"use client";

import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

type CertificateQrProps = {
  value: string;
  className?: string;
  size?: number;
};

/** Renders a QR as a data-URL image so html2canvas / print can capture it. */
export function CertificateQr({
  value,
  className,
  size = 96,
}: CertificateQrProps) {
  const [dataUrl, setDataUrl] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void QRCode.toDataURL(value, {
      width: size * 2,
      margin: 1,
      errorCorrectionLevel: "M",
      color: { dark: "#00005c", light: "#ffffff" },
    }).then((url) => {
      if (!cancelled) setDataUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!dataUrl) {
    return (
      <div
        className={cn("animate-pulse rounded-sm bg-[#e8e8f4]", className)}
        style={{ width: size, height: size }}
        aria-hidden
      />
    );
  }

  return (
    // biome-ignore lint/performance/noImgElement: data-URL QR must be a plain img for PDF capture
    <img
      src={dataUrl}
      alt="Scan to verify this certificate"
      width={size}
      height={size}
      className={cn("rounded-sm", className)}
    />
  );
}
