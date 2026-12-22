"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const DEFAULT_REFRESH_MS = 60_000;
const DEFAULT_IDLE_AFTER_MS = 2 * 60_000;

const ACTIVITY_EVENTS: (keyof WindowEventMap)[] = [
  "pointerdown",
  "pointermove",
  "keydown",
  "scroll",
  "touchstart",
  "wheel",
];

/**
 * Periodically calls router.refresh() so server components pick up data changed
 * elsewhere (e.g. another user or tab).
 *
 * Pauses when the document is hidden or the user is idle: every refresh queries
 * the database, so an abandoned tab would otherwise stop Neon from scaling to
 * zero. Refreshes straight away when an idle user comes back.
 */
export function RouterRefreshInterval({
  intervalMs = DEFAULT_REFRESH_MS,
  idleAfterMs = DEFAULT_IDLE_AFTER_MS,
}: {
  intervalMs?: number;
  idleAfterMs?: number;
}) {
  const router = useRouter();

  useEffect(() => {
    let lastActivityAt = Date.now();
    let skippedWhileIdle = false;

    function tick() {
      // PortalDataSync refreshes when a hidden tab becomes visible again.
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastActivityAt >= idleAfterMs) {
        skippedWhileIdle = true;
        return;
      }
      router.refresh();
    }

    function onActivity() {
      lastActivityAt = Date.now();
      if (skippedWhileIdle) {
        skippedWhileIdle = false;
        router.refresh();
      }
    }

    const interval = setInterval(tick, intervalMs);
    for (const event of ACTIVITY_EVENTS) {
      window.addEventListener(event, onActivity, { passive: true });
    }
    return () => {
      clearInterval(interval);
      for (const event of ACTIVITY_EVENTS) {
        window.removeEventListener(event, onActivity);
      }
    };
  }, [router, intervalMs, idleAfterMs]);

  return null;
}
