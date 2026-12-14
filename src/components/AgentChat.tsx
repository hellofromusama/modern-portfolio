"use client";

import { useEffect, useRef, useState } from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";

const MAX_CHARS = 1000;

const SUGGESTIONS = ["What does Usama work on?", "Find a time for a call"];

interface Slot {
  start: string;
  label: string;
}

function friendlyError(message: string | undefined): string {
  if (message?.includes("rate_limited")) return "Too many messages. Please wait a few minutes and try again.";
  if (message?.includes("agent_not_configured")) return "The assistant is not available right now. Please use the contact form.";
  return "Something went wrong. Please try again, or use the contact form.";
}

// Slot lists come from the tool result; the server re-validates every booking,
// so this is display only.
function readSlots(output: unknown): Slot[] {
  const slots = (output as { slots?: unknown } | undefined)?.slots;
  if (!Array.isArray(slots)) return [];
  return slots
    .filter((s): s is Slot => typeof s?.start === "string" && typeof s?.label === "string")
    .slice(0, 12);
}

export default function AgentChat() {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  const { messages, sendMessage, status, error } = useChat({
    transport: new DefaultChatTransport({ api: "/api/agent" }),
  });
  const busy = status === "submitted" || status === "streaming";

  // Focus management: into the input on open, back to the launcher on close.
  useEffect(() => {
    if (open) inputRef.current?.focus();
    else if (wasOpen.current) buttonRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, status]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const send = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    sendMessage({ text: trimmed.slice(0, MAX_CHARS) });
    setInput("");
  };

  return (
    <div className="fixed bottom-6 left-4 sm:left-6 z-50 flex flex-col items-start gap-3 font-[family-name:var(--font-geist-sans)]">
      {open && (
        <section
          id="agent-chat-panel"
          role="dialog"
          aria-label="AI assistant chat"
          className="flex flex-col w-[calc(100vw-2rem)] sm:w-[380px] max-h-[min(34rem,calc(100dvh-7rem))] rounded-2xl border backdrop-blur-md overflow-hidden"
          style={{
            background: "var(--bg-nav)",
            borderColor: "var(--border-default)",
            color: "var(--text-primary)",
            boxShadow: "var(--shadow-card)",
          }}
        >
          <header
            className="flex items-center justify-between gap-3 px-4 py-3 border-b"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <div className="min-w-0">
              <p className="text-sm font-medium">AI assistant</p>
              <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                An AI, not Usama. It can be wrong.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close chat"
              className="shrink-0 w-9 h-9 rounded-full flex items-center justify-center cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </header>

          <div
            ref={logRef}
            role="log"
            aria-live="polite"
            aria-label="Conversation"
            className="flex-1 overflow-y-auto px-4 py-3 space-y-3 text-sm"
          >
            {messages.length === 0 && (
              <div className="space-y-3">
                <p style={{ color: "var(--text-secondary)" }}>
                  Ask about Usama&apos;s work, or find a time for a call. Please do not share sensitive information.
                </p>
                <p className="text-xs" style={{ color: "var(--text-muted)" }}>
                  Chats are logged without personal details to improve the assistant.
                </p>
                <div className="flex flex-wrap gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => send(s)}
                      className="px-3 py-1.5 rounded-full border text-xs cursor-pointer motion-safe:transition-colors hover:[border-color:var(--border-hover)]"
                      style={{ borderColor: "var(--border-default)", color: "var(--text-secondary)" }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div key={m.id} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                <div
                  className="max-w-[88%] rounded-2xl px-3.5 py-2 whitespace-pre-wrap break-words space-y-2"
                  style={
                    m.role === "user"
                      ? { background: "var(--btn-primary-bg)", color: "var(--btn-primary-text)" }
                      : { background: "var(--bg-elevated)", color: "var(--text-primary)" }
                  }
                >
                  {m.parts.map((part, i) => {
                    if (part.type === "text") return part.text ? <p key={i}>{part.text}</p> : null;
                    if (part.type === "tool-get_free_slots") {
                      if (part.state !== "output-available") {
                        return <p key={i} style={{ color: "var(--text-muted)" }}>Checking the calendar...</p>;
                      }
                      const slots = readSlots(part.output);
                      if (slots.length === 0) return null;
                      return (
                        <div key={i} className="flex flex-wrap gap-1.5">
                          {slots.map((s) => (
                            <button
                              key={s.start}
                              type="button"
                              disabled={busy}
                              onClick={() => send(`I would like the slot ${s.label} (${s.start})`)}
                              className="px-2.5 py-1 rounded-full border text-xs cursor-pointer disabled:opacity-50 motion-safe:transition-colors hover:[border-color:var(--border-hover)]"
                              style={{ borderColor: "var(--border-default)", color: "var(--text-primary)" }}
                            >
                              {s.label}
                            </button>
                          ))}
                        </div>
                      );
                    }
                    if (part.type === "tool-request_booking" && part.state !== "output-available") {
                      return <p key={i} style={{ color: "var(--text-muted)" }}>Sending the request...</p>;
                    }
                    return null;
                  })}
                </div>
              </div>
            ))}

            {status === "submitted" && (
              <p style={{ color: "var(--text-muted)" }} className="text-xs">
                Thinking...
              </p>
            )}
            {error && (
              <p role="alert" className="text-xs" style={{ color: "#f87171" }}>
                {friendlyError(error.message)}
              </p>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex items-center gap-2 px-3 py-3 border-t"
            style={{ borderColor: "var(--border-subtle)" }}
          >
            <label htmlFor="agent-chat-input" className="sr-only">
              Message the AI assistant
            </label>
            <input
              id="agent-chat-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={MAX_CHARS}
              autoComplete="off"
              placeholder="Type a message"
              className="flex-1 min-w-0 rounded-full border px-4 py-2 text-sm bg-transparent"
              style={{ borderColor: "var(--border-default)", color: "var(--text-primary)" }}
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              className="shrink-0 rounded-full px-4 py-2 text-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              style={{ background: "var(--btn-primary-bg)", color: "var(--btn-primary-text)" }}
            >
              Send
            </button>
          </form>
        </section>
      )}

      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="agent-chat-panel"
        className="flex items-center gap-2 px-4 py-2.5 rounded-full border text-sm backdrop-blur-md cursor-pointer motion-safe:transition-colors hover:[border-color:var(--border-hover)]"
        style={{
          background: "var(--bg-nav)",
          borderColor: "var(--border-default)",
          color: "var(--text-primary)",
        }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ color: "var(--accent-violet)" }}>
          <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z" />
          <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" />
        </svg>
        <span>AI assistant</span>
      </button>
    </div>
  );
}
