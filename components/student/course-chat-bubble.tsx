"use client";

import { Bot, Loader2, MessageCircle, Send, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { TypeAnimation } from "react-type-animation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Turn = {
  role: "user" | "assistant";
  content: string;
  /** Still being typed out on screen. */
  typing?: boolean;
};

const TYPING_DELAY_MS = 16;
/** Longer replies type several characters per step, so none takes too long. */
const MAX_TYPING_STEPS = 250;

function splitForTyping(text: string): string[] {
  const chars = Array.from(text);
  const size = Math.max(1, Math.ceil(chars.length / MAX_TYPING_STEPS));
  const parts: string[] = [];
  for (let i = 0; i < chars.length; i += size) {
    parts.push(chars.slice(i, i + size).join(""));
  }
  return parts;
}

function stopTyping(turns: Turn[]): Turn[] {
  return turns.map(({ role, content }) => ({ role, content }));
}

function TypedReply({ text, onDone }: { text: string; onDone: () => void }) {
  return (
    <>
      {/* Screen readers get the whole reply once, not letter by letter. */}
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        <TypeAnimation
          sequence={[text, onDone]}
          splitter={splitForTyping}
          speed={{ type: "keyStrokeDelayInMs", value: TYPING_DELAY_MS }}
          wrapper="span"
          cursor
        />
      </span>
    </>
  );
}

export function CourseChatBubble({
  courseId,
  disabled,
}: {
  courseId: string;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([
    {
      role: "assistant",
      content: disabled
        ? "This course has no lesson content for the assistant yet."
        : "Hi, I'm your course assistant! I can explain a concept, recap what you've completed or quiz you on a topic. What would you like to work on?",
    },
  ]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);

  // Follow the reply as it types, unless the student has scrolled up to read.
  useEffect(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!open || !scroller || !content) return;
    followRef.current = true;
    const observer = new ResizeObserver(() => {
      if (followRef.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [open]);

  function toggle() {
    // Otherwise a half-typed reply would start again on reopening.
    setTurns(stopTyping);
    setOpen((v) => !v);
  }

  async function send() {
    const message = input.trim();
    if (!message || sending || disabled) return;
    setInput("");
    setError(null);
    const previous = stopTyping(turns);
    const history = previous.slice(-8);
    followRef.current = true;
    setTurns([...previous, { role: "user", content: message }]);
    // Put the question back in the box so it can be sent again.
    const fail = (text: string) => {
      setTurns(previous);
      setInput(message);
      setError(text);
    };
    setSending(true);

    try {
      const res = await fetch("/api/ai/course-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          courseId,
          message,
          history,
        }),
      });
      const body = (await res.json().catch(() => null)) as {
        error?: string;
        reply?: string;
      } | null;
      if (!res.ok) {
        fail(
          typeof body?.error === "string"
            ? body.error
            : "Assistant is unavailable right now.",
        );
        return;
      }
      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          content: body?.reply ?? "I could not generate a reply just now.",
          typing: !window.matchMedia("(prefers-reduced-motion: reduce)")
            .matches,
        },
      ]);
    } catch {
      fail("Could not reach the assistant. Check your connection.");
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        size={open ? "icon" : "default"}
        onClick={toggle}
        className={cn(
          "fixed z-[85] bg-primary text-primary-foreground shadow-lg hover:bg-[var(--primary-strong)]",
          "bottom-36 right-4 md:bottom-32 lg:bottom-24 lg:right-6",
          !open && "gap-1.5 rounded-full px-3 sm:px-4",
        )}
        aria-label={open ? "Close course assistant" : "Open course assistant"}
      >
        {open ? (
          <X className="h-5 w-5 shrink-0" />
        ) : (
          <>
            <MessageCircle className="h-5 w-5 shrink-0" />
            <span className="text-xs font-semibold lg:hidden">Help</span>
          </>
        )}
      </Button>

      {open ? (
        <Card
          className={cn(
            "fixed z-[85] flex w-[min(92vw,380px)] flex-col gap-0 overflow-hidden border-[#d1d7dc] py-0 shadow-lg",
            "max-h-[min(36rem,calc(100dvh-14rem))]",
            "bottom-52 right-4 md:bottom-48 lg:bottom-40 lg:right-6",
          )}
        >
          <CardHeader className="shrink-0 border-b border-[#d1d7dc] bg-[#f7f9fa] px-4 py-3">
            <CardTitle className="flex items-center gap-2 text-sm font-semibold">
              <Bot className="h-4 w-4 text-primary" />
              Course assistant
            </CardTitle>
            <p className="text-[11px] text-muted-foreground">
              Grounded in your enrolled course content
            </p>
          </CardHeader>

          <div
            ref={scrollRef}
            role="log"
            aria-label="Conversation"
            onScroll={(e) => {
              const el = e.currentTarget;
              followRef.current =
                el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            }}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3"
          >
            <div ref={contentRef} className="space-y-2">
              {turns.map((t, i) => (
                <div
                  key={`${t.role}-${i}`}
                  className={
                    t.role === "user"
                      ? "ml-auto max-w-[88%] rounded-lg bg-primary px-3 py-2 text-xs text-primary-foreground"
                      : "max-w-[88%] whitespace-pre-wrap rounded-lg border border-[#d1d7dc] bg-background px-3 py-2 text-xs"
                  }
                >
                  {t.typing ? (
                    <TypedReply
                      text={t.content}
                      onDone={() => setTurns(stopTyping)}
                    />
                  ) : (
                    t.content
                  )}
                </div>
              ))}
              {sending ? (
                <div className="inline-flex items-center gap-1 rounded-lg border border-[#d1d7dc] px-3 py-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Thinking...
                </div>
              ) : null}
            </div>
          </div>

          <CardContent className="relative z-10 shrink-0 border-t border-[#d1d7dc] bg-card p-3">
            <div className="flex items-center gap-2">
              <Input
                value={input}
                maxLength={1200}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void send();
                }}
                disabled={sending || disabled}
                placeholder={
                  disabled
                    ? "Complete lessons to unlock context chat"
                    : "Ask a question"
                }
                className="h-10"
              />
              <Button
                type="button"
                size="icon"
                onClick={() => void send()}
                disabled={sending || disabled || !input.trim()}
                aria-label="Send message"
              >
                <Send className="h-4 w-4" />
              </Button>
            </div>
            {error ? (
              <Alert variant="destructive" className="mt-2 py-2">
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
