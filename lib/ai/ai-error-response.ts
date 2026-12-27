import { NextResponse } from "next/server";
import {
  AiBusyError,
  AiConfigurationError,
  AiProviderError,
} from "@/lib/ai/ai-errors";
import { retryAfterSeconds } from "@/lib/rate-limit";

/** Student-safe response for a failed AI request. */
export function aiErrorResponse(error: unknown, fallback: string) {
  if (error instanceof AiBusyError) {
    return NextResponse.json(
      { error: error.message },
      {
        status: 503,
        headers: { "Retry-After": String(retryAfterSeconds(error.resetAt)) },
      },
    );
  }
  if (error instanceof AiConfigurationError) {
    return NextResponse.json({ error: error.message }, { status: 503 });
  }
  if (error instanceof AiProviderError) {
    return NextResponse.json({ error: fallback }, { status: 502 });
  }
  console.error("[ai] Unexpected error", error);
  return NextResponse.json({ error: fallback }, { status: 500 });
}
