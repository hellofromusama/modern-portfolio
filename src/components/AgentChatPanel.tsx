"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { AnimatePresence, motion, useDragControls, useReducedMotion, type PanInfo } from "motion/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  BOOKING_MESSAGE_PATTERN,
  buildBookingMessage,
  groupSlotsByDay,
  isPendingBooking,
  readSlots,
  validateBookingDetails,
  type BookingDetails,
  type UiSlot,
} from "@/lib/agent/chat-ui";
import {
  readArchitecture,
  readAvailability,
  readProject,
  readProjectNames,
  readResume,
  readSkillGroups,
  readTimeline,
  type UiAvailability,
  type UiProject,
  type UiSkillGroup,
  type UiTimeline,
} from "@/lib/agent/content-ui";
import { END_NOTICE, chooseMode, type EndReason, type VoiceSupport } from "@/lib/agent/voice/client/call-state";
import { detectVoiceSupport } from "@/lib/agent/voice/client/support";

// Set at build time by next.config.ts from AGENT_VOICE_ENABLED. Off: no button, and the call code is not shipped.
const VoiceCall = process.env.AGENT_VOICE_UI === "true" ? dynamic(() => import("./VoiceCall"), { ssr: false }) : null;

const MAX_CHARS = 1000;
const DAYS_SHOWN_FIRST = 3;
const SUGGESTIONS = ["Book a call", "What do you work on?", "See your projects"];
const EASE_OUT = [0.32, 0.72, 0, 1] as const; // iOS sheet curve

function friendlyError(message: string | undefined): string {
  if (message?.includes("rate_limited")) return "Too many messages. Please wait a few minutes and try again.";
  if (message?.includes("agent_not_configured")) return "The assistant is not available right now. Please use the contact form.";
  return "Something went wrong. Please try again, or use the contact form.";
}

const PHONE_QUERY = "(max-width: 639px)";

// Client-only component (loaded with ssr: false), so the first render already knows the size.
// Starting from the real value matters: motion keeps the initial values of the first variant.
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  useLayoutEffect(() => {
    const mq = window.matchMedia(PHONE_QUERY);
    const update = () => setMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return mobile;
}

// Tracks the on-screen keyboard through the visual viewport so the composer stays visible.
function useKeyboardInset(enabled: boolean): { inset: number; height: number | null } {
  const [state, setState] = useState<{ inset: number; height: number | null }>({ inset: 0, height: null });
  useEffect(() => {
    const vv = window.visualViewport;
    if (!enabled || !vv) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setState({ inset, height: vv.height });
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
    };
  }, [enabled]);
  return state;
}

function displayUserText(text: string): string {
  if (!BOOKING_MESSAGE_PATTERN.test(text)) return text;
  return text
    .split("\n")
    .filter((line) => !/^slot_start:/i.test(line))
    .join("\n");
}

/** What browser speech reads aloud after a chat turn. The slot list is a card, so it has no text of its own. */
function spokenReply(m: UIMessage | undefined, error: Error | undefined): string {
  if (error) return friendlyError(error.message);
  const text = m?.role === "assistant" ? m.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ").trim() : "";
  return text || "Here are the free times in Perth time. Tap one on the screen to request it.";
}

interface ActiveCall {
  id: string;
  audio: AudioContext | null;
  support: VoiceSupport;
  /** Messages before the call. Only newer cards belong on the call screen. */
  from: number;
}

function hasVisibleText(m: UIMessage | undefined): boolean {
  return !!m?.parts.some((p) => p.type === "text" && p.text.trim().length > 0);
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export default function AgentChatPanel({ open, onClose }: Props) {
  const [input, setInput] = useState("");
  const reduce = useReducedMotion();
  const { messages, setMessages, sendMessage, status, error } = useChat({
    transport: new DefaultChatTransport({ api: "/api/agent" }),
  });
  const busy = status === "submitted" || status === "streaming";

  const send = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;
      sendMessage({ text: trimmed.slice(0, MAX_CHARS) });
      setInput("");
    },
    [busy, sendMessage],
  );

  // Voice call. Its slot list and booking result are added to the chat as normal
  // tool messages, so the call screen and the chat show the same cards.
  const [voice] = useState<VoiceSupport | null>(() => {
    if (!VoiceCall) return null;
    const support = detectVoiceSupport();
    return chooseMode(support) ? support : null;
  });
  const [call, setCall] = useState<ActiveCall | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const startCall = () => {
    if (!voice) return;
    setNotice(null);
    setCall({
      id: `voice-${Date.now()}`,
      audio: chooseMode(voice) === "live" ? new AudioContext() : null,
      support: voice,
      from: messages.length,
    });
  };
  const endCall = (reason: EndReason) => {
    setCall(null);
    setNotice(END_NOTICE[reason]);
  };
  const addToolResult = (name: string, output: unknown) => {
    const shown = name === "get_free_slots" ? readSlots(output).length > 0 : isPendingBooking(output);
    if (!call || !shown) return;
    const id = `${call.id}-${name}`;
    const message = {
      id,
      role: "assistant",
      parts: [{ type: `tool-${name}`, toolCallId: id, state: "output-available", input: {}, output }],
    } as UIMessage;
    // One card per tool and call: a second look at the calendar replaces the first.
    setMessages((prev) => [...prev.filter((m) => m.id !== id), message]);
  };

  return (
    <AnimatePresence>
      {open && (
        <Sheet
          key="sheet"
          onClose={() => {
            setCall(null);
            onClose();
          }}
          messages={messages}
          status={status}
          busy={busy}
          error={error}
          input={input}
          setInput={setInput}
          send={(text) => {
            setNotice(null);
            send(text);
          }}
          notice={notice}
          onCall={voice ? startCall : undefined}
          call={
            call && VoiceCall ? (
              <VoiceCall
                key={call.id}
                audio={call.audio}
                support={call.support}
                reduce={!!reduce}
                chatBusy={busy}
                chatReply={spokenReply(messages[messages.length - 1], error)}
                chatSend={send}
                renderCards={(sendInCall) => callCard(messages.slice(call.from), busy, !!reduce, sendInCall)}
                onToolResult={addToolResult}
                onEnd={endCall}
              />
            ) : null
          }
        />
      )}
    </AnimatePresence>
  );
}

/** The newest card of this call: the booking result once there is one, else the latest slot list. */
function callCard(messages: UIMessage[], busy: boolean, reduce: boolean, send: (text: string) => void) {
  const outputs = (type: string) =>
    messages.flatMap((m) => m.parts.flatMap((p) => (p.type === type && "output" in p ? [{ id: m.id, output: p.output as unknown }] : [])));
  const booking = outputs("tool-request_booking").findLast((p) => isPendingBooking(p.output));
  if (booking && isPendingBooking(booking.output)) return <ConfirmationCard slot={booking.output.slot} />;
  const list = outputs("tool-get_free_slots").findLast((p) => readSlots(p.output).length > 0);
  return list ? <SlotPicker key={list.id} slots={readSlots(list.output)} disabled={busy} send={send} reduce={reduce} /> : null;
}

interface SheetProps {
  onClose: () => void;
  messages: UIMessage[];
  status: string;
  busy: boolean;
  error: Error | undefined;
  input: string;
  setInput: (v: string) => void;
  send: (text: string) => void;
  /** One line about how the last call ended. */
  notice: string | null;
  /** Undefined hides the Call button. */
  onCall: (() => void) | undefined;
  /** The call screen. It replaces the messages and the composer while a call runs. */
  call: React.ReactNode;
}

function Sheet({ onClose, messages, status, busy, error, input, setInput, send, notice, onCall, call }: SheetProps) {
  const reduce = useReducedMotion();
  const mobile = useIsMobile();
  const keyboard = useKeyboardInset(mobile);
  const dragControls = useDragControls();
  const panelRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const inCall = !!call;

  // Focus moves into the sheet on open. On phones focus the sheet itself so the keyboard does not jump up.
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (window.matchMedia(PHONE_QUERY).matches) panelRef.current?.focus();
      else inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(t);
  }, []);

  // Esc closes; Tab stays inside the dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab" || !panelRef.current) return;
      const focusables = [
        ...panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ].filter((el) => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === panelRef.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Lock page scroll behind the phone sheet.
  useEffect(() => {
    if (!mobile) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [mobile]);

  const last = messages[messages.length - 1];
  const typing = status === "submitted" || (status === "streaming" && (last?.role !== "assistant" || !hasVisibleText(last)));
  const toolRunning =
    last?.role === "assistant" &&
    last.parts.some((p) => p.type.startsWith("tool-") && "state" in p && p.state !== "output-available" && p.state !== "output-error");

  // Follow the latest message. When the latest reply carries a slot list, show the
  // list from its top instead, so the first day is not scrolled away.
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const behavior = reduce ? "auto" : "smooth";
    const pickers = logRef.current?.querySelectorAll<HTMLElement>("[data-slot-picker]");
    const lastHasSlots = last?.role === "assistant" && last.parts.some((p) => p.type === "tool-get_free_slots" && "output" in p);
    if (lastHasSlots && pickers && pickers.length > 0) pickers[pickers.length - 1].scrollIntoView({ behavior, block: "start" });
    else endRef.current?.scrollIntoView({ behavior, block: "end" });
  }, [messages, typing, reduce, last, inCall, notice]);

  // Focus goes back to the Call button when the call screen closes.
  const callButtonRef = useRef<HTMLButtonElement>(null);
  const wasInCall = useRef(false);
  useEffect(() => {
    if (wasInCall.current && !inCall) callButtonRef.current?.focus();
    wasInCall.current = inCall;
  }, [inCall]);

  const booked = useMemo(
    () =>
      messages.some((m) => m.parts.some((p) => p.type === "tool-request_booking" && "output" in p && isPendingBooking(p.output))),
    [messages],
  );

  const onDragEnd = (_: unknown, info: PanInfo) => {
    if (info.offset.y > 120 || info.velocity.y > 600) onClose();
  };

  const sheetMotion = mobile
    ? {
        initial: { y: "100%", opacity: 1, scale: 1 },
        animate: { y: 0, opacity: 1, scale: 1 },
        exit: { y: "100%", opacity: 1, scale: 1 },
      }
    : {
        initial: { opacity: 0, y: 16, scale: 0.98 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: { opacity: 0, y: 16, scale: 0.98 },
      };

  const mobileHeight = keyboard.height ? `min(88dvh, ${Math.round(keyboard.height - 8)}px)` : "88dvh";

  return (
    <>
      {mobile && (
        <motion.div
          aria-hidden="true"
          className="fixed inset-0 z-[69] bg-black/45"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.2 }}
          onClick={onClose}
        />
      )}
      <motion.section
        ref={panelRef}
        id="agent-chat-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-float="chat-panel"
        data-keyboard={keyboard.inset > 0}
        className={cn(
          "group/sheet fixed z-[70] flex flex-col overflow-hidden border outline-none backdrop-blur-2xl font-[family-name:var(--font-geist-sans)]",
          mobile ? "inset-x-0 rounded-t-[28px] border-b-0" : "float-chat-panel w-[400px] rounded-[28px]",
          inCall && "float-chat-panel-call",
        )}
        style={{
          background: "var(--chat-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-primary)",
          boxShadow: "var(--chat-shadow)",
          ...(mobile
            ? {
                bottom: keyboard.inset,
                height: mobileHeight,
                paddingBottom: keyboard.inset > 0 ? 0 : "env(safe-area-inset-bottom)",
              }
            : {}),
        }}
        {...sheetMotion}
        transition={reduce ? { duration: 0 } : mobile ? { duration: 0.42, ease: EASE_OUT } : { duration: 0.22, ease: EASE_OUT }}
        drag={mobile ? "y" : false}
        dragControls={dragControls}
        dragListener={false}
        dragConstraints={{ top: 0, bottom: 0 }}
        dragElastic={{ top: 0, bottom: 0.6 }}
        onDragEnd={onDragEnd}
      >
        {/* Header (also the drag handle on phones) */}
        <header
          className="shrink-0 touch-none border-b px-4 pb-3"
          style={{ borderColor: "var(--border-subtle)" }}
          onPointerDown={(e) => {
            if (mobile) dragControls.start(e);
          }}
        >
          {mobile ? (
            <div className="flex justify-center pt-2 pb-2" aria-hidden="true">
              <span className="h-1.5 w-10 rounded-full" style={{ background: "var(--chat-grabber)" }} />
            </div>
          ) : (
            <div className="pt-3" />
          )}
          <div className="flex items-center gap-3">
            <span
              className="flex size-10 shrink-0 items-center justify-center rounded-full"
              style={{ background: "var(--chat-accent-soft)" }}
              aria-hidden="true"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--accent-violet)" }}>
                <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z" />
                <path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15z" />
              </svg>
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="text-[15px] font-semibold leading-tight">
                Usama&apos;s AI assistant
              </h2>
              <p className="mt-0.5 flex items-start gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                <span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: "#22c55e" }} aria-hidden="true" />
                Online. An AI, not Usama. It can be wrong.
              </p>
            </div>
            {onCall && !inCall && (
              <Button
                ref={callButtonRef}
                variant="outline"
                size="sm"
                onClick={onCall}
                disabled={busy}
                aria-label="Call the AI assistant"
                onPointerDown={(e) => e.stopPropagation()}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.8.6a2 2 0 0 1 1.7 2.1z" />
                </svg>
                Call
              </Button>
            )}
            <Button variant="ghost" size="icon" onClick={onClose} aria-label={inCall ? "End call and close chat" : "Close chat"} onPointerDown={(e) => e.stopPropagation()}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </Button>
          </div>
        </header>

        {call}

        {/* Messages */}
        {!inCall && (
        <div
          ref={logRef}
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label="Conversation"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4"
        >
          <div className="flex flex-col gap-3 text-[15px] leading-relaxed sm:text-sm">
            {messages.length === 0 && (
              <div className="flex flex-col gap-4 pt-2">
                <div className="max-w-[88%] rounded-[20px] rounded-bl-md px-4 py-2.5" style={{ background: "var(--chat-bubble-ai)" }}>
                  Hi! I can tell you about Usama&apos;s work, or help you book a 30 minute call. Please do not share sensitive information.
                </div>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Suggestions">
                  {SUGGESTIONS.map((s) => (
                    <Button key={s} variant="outline" size="sm" onClick={() => send(s)} disabled={busy}>
                      {s}
                    </Button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <MessageView key={m.id} message={m} busy={busy} booked={booked} reduce={!!reduce} send={send} />
            ))}

            {typing && <TypingIndicator calendar={toolRunning} reduce={!!reduce} />}

            {error && (
              <p role="alert" className="rounded-2xl px-4 py-2.5 text-sm" style={{ background: "var(--chat-error-bg)", color: "var(--chat-error-text)" }}>
                {friendlyError(error.message)}
              </p>
            )}
            {notice && (
              <p role="status" data-call-notice className="rounded-2xl border px-4 py-2.5 text-sm" style={{ borderColor: "var(--border-default)", background: "var(--chat-card)" }}>
                {notice}
              </p>
            )}
            <div ref={endRef} />
          </div>
        </div>
        )}

        {/* Composer */}
        {!inCall && (
        <div className="shrink-0 border-t px-3 pt-3 pb-2" style={{ borderColor: "var(--border-subtle)" }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex items-center gap-2"
          >
            <label htmlFor="agent-chat-input" className="sr-only">
              Message the AI assistant
            </label>
            <Input
              id="agent-chat-input"
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={MAX_CHARS}
              autoComplete="off"
              enterKeyHint="send"
              placeholder="Message"
              className="rounded-full px-4"
            />
            <Button type="submit" size="icon" disabled={busy || !input.trim()} aria-label="Send message">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5M5 12l7-7 7 7" />
              </svg>
            </Button>
          </form>
          <p className="px-2 pt-2 text-center text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>
            Chats are logged without personal details to improve the assistant.
          </p>
        </div>
        )}
      </motion.section>
    </>
  );
}

function TypingIndicator({ calendar, reduce }: { calendar: boolean; reduce: boolean }) {
  const label = calendar ? "Checking the calendar" : "Assistant is typing";
  return (
    <div className="flex justify-start">
      <div
        className="flex items-center gap-2 rounded-[20px] rounded-bl-md px-4 py-3"
        style={{ background: "var(--chat-bubble-ai)" }}
        role="status"
        aria-label={label}
      >
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="size-2 rounded-full"
            style={{ background: "var(--text-secondary)" }}
            animate={reduce ? { opacity: 0.7 } : { opacity: [0.3, 1, 0.3], y: [0, -3, 0] }}
            transition={reduce ? { duration: 0 } : { duration: 1, repeat: Infinity, delay: i * 0.15, ease: "easeInOut" }}
          />
        ))}
        {calendar && (
          <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
            Checking the calendar
          </span>
        )}
      </div>
    </div>
  );
}

function MessageView({
  message,
  busy,
  booked,
  reduce,
  send,
}: {
  message: UIMessage;
  busy: boolean;
  booked: boolean;
  reduce: boolean;
  send: (text: string) => void;
}) {
  const mine = message.role === "user";
  return (
    <>
      {[...message.parts.entries()]
        .sort(([, a], [, b]) => Number(a.type !== "text") - Number(b.type !== "text"))
        .map(([i, part]) => {
        const key = `${message.id}-${i}`;
        if (part.type === "text") {
          if (!part.text.trim()) return null;
          return (
            <motion.div
              key={key}
              className={cn("flex", mine ? "justify-end" : "justify-start")}
              initial={reduce ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: EASE_OUT }}
            >
              <div
                className={cn("max-w-[85%] whitespace-pre-wrap break-words rounded-[20px] px-4 py-2.5", mine ? "rounded-br-md" : "rounded-bl-md")}
                style={
                  mine
                    ? { background: "var(--chat-bubble-me)", color: "var(--chat-bubble-me-text)" }
                    : { background: "var(--chat-bubble-ai)", color: "var(--text-primary)" }
                }
              >
                {mine ? displayUserText(part.text) : part.text}
              </div>
            </motion.div>
          );
        }
        if (part.type === "tool-get_free_slots" && part.state === "output-available") {
          const slots = readSlots(part.output);
          if (slots.length === 0) return null;
          return <SlotPicker key={key} slots={slots} disabled={busy || booked} send={send} reduce={reduce} />;
        }
        if (part.type === "tool-request_booking" && part.state === "output-available" && isPendingBooking(part.output)) {
          return <ConfirmationCard key={key} slot={part.output.slot} />;
        }
        if (!("state" in part) || part.state !== "output-available") return null;
        // Content tool cards. Drawn from the tool output only, never from model text.
        if (part.type === "tool-project_explainer") {
          const project = readProject(part.output);
          if (project) return <ProjectCard key={key} project={project} />;
          const names = readProjectNames(part.output);
          return names.length > 0 ? <ProjectNamesCard key={key} names={names} /> : null;
        }
        if (part.type === "tool-skills_overview") {
          const groups = readSkillGroups(part.output);
          return groups.length > 0 ? <SkillsCard key={key} groups={groups} /> : null;
        }
        if (part.type === "tool-project_timeline") {
          const timeline = readTimeline(part.output);
          return timeline ? <TimelineCard key={key} timeline={timeline} /> : null;
        }
        if (part.type === "tool-resume_link") {
          const resume = readResume(part.output);
          return resume ? <ResumeCard key={key} path={resume.path} label={resume.label} /> : null;
        }
        if (part.type === "tool-next_availability") {
          const availability = readAvailability(part.output);
          return availability ? (
            <AvailabilityCard key={key} availability={availability} disabled={busy || booked} send={send} />
          ) : null;
        }
        if (part.type === "tool-architecture_explainer") {
          const points = readArchitecture(part.output);
          return points.length > 0 ? <ArchitectureCard key={key} points={points} /> : null;
        }
        return null;
      })}
    </>
  );
}

function SlotPicker({
  slots,
  disabled,
  send,
  reduce,
}: {
  slots: UiSlot[];
  disabled: boolean;
  send: (text: string) => void;
  reduce: boolean;
}) {
  const days = useMemo(() => groupSlotsByDay(slots), [slots]);
  const [showAll, setShowAll] = useState(false);
  const [picked, setPicked] = useState<UiSlot | null>(null);
  const visible = showAll ? days : days.slice(0, DAYS_SHOWN_FIRST);
  const hidden = days.length - visible.length;

  return (
    <div data-slot-picker className="scroll-mt-2 rounded-[22px] border p-3" style={{ borderColor: "var(--border-subtle)", background: "var(--chat-card)" }}>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <p className="text-sm font-semibold">Pick a time</p>
        <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
          Perth time, 30 min
        </p>
      </div>
      <div className="flex flex-col gap-3">
        {visible.map((day) => {
          const pickedTime = picked ? day.slots.find((s) => s.start === picked.start) : undefined;
          return (
            <section key={day.key} aria-label={day.heading}>
              <h3 className="px-1 pb-1.5 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
                {day.heading}
              </h3>
              <div className="grid grid-cols-3 gap-2">
                {day.slots.map((s) => {
                  const selected = picked?.start === s.start;
                  return (
                    <button
                      key={s.start}
                      type="button"
                      disabled={disabled}
                      aria-pressed={selected}
                      aria-label={`${day.heading}, ${s.time} Perth time`}
                      onClick={() => setPicked(selected ? null : s)}
                      className={cn(
                        "h-11 cursor-pointer rounded-xl border text-sm font-medium tabular-nums transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-blue)] motion-reduce:transition-none motion-reduce:active:scale-100",
                        selected ? "border-transparent" : "hover:border-[var(--border-hover)] hover:bg-[var(--chat-chip-hover)]",
                      )}
                      style={
                        selected
                          ? { background: "var(--chat-bubble-me)", color: "var(--chat-bubble-me-text)" }
                          : { borderColor: "var(--border-default)", color: "var(--text-primary)" }
                      }
                    >
                      {s.time}
                    </button>
                  );
                })}
              </div>
              <AnimatePresence initial={false}>
                {picked && pickedTime && !disabled && (
                  <BookingForm
                    key={picked.start}
                    slot={picked}
                    heading={`${day.heading}, ${pickedTime.time}`}
                    reduce={reduce}
                    onCancel={() => setPicked(null)}
                    onSubmit={(details) => {
                      send(buildBookingMessage(picked, details));
                      setPicked(null);
                    }}
                  />
                )}
              </AnimatePresence>
            </section>
          );
        })}
      </div>
      {hidden > 0 && (
        <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => setShowAll(true)}>
          Show more days ({hidden})
        </Button>
      )}
    </div>
  );
}

function BookingForm({
  slot,
  heading,
  reduce,
  onCancel,
  onSubmit,
}: {
  slot: UiSlot;
  heading: string;
  reduce: boolean;
  onCancel: () => void;
  onSubmit: (d: BookingDetails) => void;
}) {
  const [details, setDetails] = useState<BookingDetails>({ name: "", email: "", topic: "" });
  const [errors, setErrors] = useState<ReturnType<typeof validateBookingDetails>>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const id = useId();

  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    nameRef.current?.focus({ preventScroll: true });
    // Wait for the open animation, then bring the whole card (with its button) into view.
    const t = window.setTimeout(
      () => formRef.current?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "nearest" }),
      reduce ? 0 : 260,
    );
    return () => window.clearTimeout(t);
  }, [reduce]);

  const field = (k: keyof BookingDetails) => ({
    id: `${id}-${k}`,
    value: details[k] ?? "",
    "aria-invalid": errors[k] ? true : undefined,
    "aria-describedby": errors[k] ? `${id}-${k}-err` : undefined,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => setDetails((d) => ({ ...d, [k]: e.target.value })),
  });

  return (
    <motion.form
      ref={formRef}
      initial={reduce ? false : { opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
      transition={{ duration: reduce ? 0 : 0.24, ease: EASE_OUT }}
      className="overflow-hidden"
      noValidate
      aria-label={`Request ${slot.label}`}
      onSubmit={(e) => {
        e.preventDefault();
        const found = validateBookingDetails(details);
        setErrors(found);
        const firstBad = (["name", "email", "topic"] as const).find((k) => found[k]);
        if (firstBad) {
          document.getElementById(`${id}-${firstBad}`)?.focus();
          return;
        }
        onSubmit(details);
      }}
    >
      <div className="mt-3 flex flex-col gap-2.5 rounded-2xl border p-3" style={{ borderColor: "var(--border-default)", background: "var(--chat-surface)" }}>
        <p className="text-sm font-semibold">
          {heading}{" "}
          <span className="font-normal" style={{ color: "var(--text-secondary)" }}>
            Perth time
          </span>
        </p>
        <FormRow label="Name" htmlFor={`${id}-name`} error={errors.name} errorId={`${id}-name-err`}>
          <Input ref={nameRef} autoComplete="name" maxLength={80} {...field("name")} />
        </FormRow>
        <FormRow label="Email" htmlFor={`${id}-email`} error={errors.email} errorId={`${id}-email-err`}>
          <Input type="email" inputMode="email" autoComplete="email" maxLength={254} spellCheck={false} {...field("email")} />
        </FormRow>
        <FormRow label="Topic (optional)" htmlFor={`${id}-topic`} error={errors.topic} errorId={`${id}-topic-err`}>
          <Input maxLength={300} placeholder="What would you like to talk about?" {...field("topic")} />
        </FormRow>
        <div className="flex gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" className="flex-1">
            Request this time
          </Button>
        </div>
      </div>
    </motion.form>
  );
}

function FormRow({
  label,
  htmlFor,
  error,
  errorId,
  children,
}: {
  label: string;
  htmlFor: string;
  error?: string;
  errorId: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="px-1 text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
        {label}
      </label>
      {children}
      {error && (
        <p id={errorId} className="px-1 text-xs" style={{ color: "var(--chat-error-text)" }}>
          {error}
        </p>
      )}
    </div>
  );
}

function ConfirmationCard({ slot }: { slot?: UiSlot }) {
  const day = slot ? groupSlotsByDay([slot])[0] : undefined;
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-[22px] border p-4"
      style={{ borderColor: "var(--chat-success-border)", background: "var(--chat-success-bg)" }}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full" style={{ background: "#15803d", color: "#fff" }} aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold">Request sent.</p>
        {day && (
          <p className="text-sm tabular-nums" style={{ color: "var(--text-secondary)" }}>
            {day.heading}, {day.slots[0].time} Perth time
          </p>
        )}
        <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
          You get a calendar invitation after the owner confirms.
        </p>
      </div>
    </div>
  );
}

function ToolCard({ title, aside, children }: { title: string; aside?: string; children: React.ReactNode }) {
  return (
    <div data-tool-card className="rounded-[22px] border p-3" style={{ borderColor: "var(--border-subtle)", background: "var(--chat-card)" }}>
      <div className="flex items-baseline justify-between gap-3 px-1 pb-2">
        <p className="text-sm font-semibold">{title}</p>
        {aside && (
          <p className="shrink-0 text-xs" style={{ color: "var(--text-secondary)" }}>
            {aside}
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

const chipStyle = { borderColor: "var(--border-default)", color: "var(--text-primary)" } as const;
const CHIP = "inline-flex items-center rounded-full border px-2.5 py-1 text-xs leading-tight";
const ACTION =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border px-4 text-sm font-medium transition-[background-color,border-color] duration-150 hover:border-[var(--border-hover)] hover:bg-[var(--chat-chip-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-blue)] motion-reduce:transition-none";

function ProjectCard({ project }: { project: UiProject }) {
  return (
    <ToolCard title="Project">
      <div className="flex flex-col gap-2 px-1">
        <div>
          <p className="text-[15px] font-semibold leading-snug">{project.title}</p>
          <p className="mt-0.5 text-xs font-medium" style={{ color: "var(--accent-violet)" }}>
            {project.status}
          </p>
        </div>
        <p className="text-sm leading-relaxed" style={{ color: "var(--text-secondary)" }}>
          {project.description}
        </p>
        {project.tech.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Tech">
            {project.tech.map((t) => (
              <li key={t} className={CHIP} style={chipStyle}>
                {t}
              </li>
            ))}
          </ul>
        )}
      </div>
    </ToolCard>
  );
}

function ProjectNamesCard({ names }: { names: string[] }) {
  return (
    <ToolCard title="Projects on this site">
      <ul className="flex flex-col gap-1 px-1 text-sm">
        {names.map((n) => (
          <li key={n} style={{ color: "var(--text-secondary)" }}>
            {n}
          </li>
        ))}
      </ul>
    </ToolCard>
  );
}

function SkillsCard({ groups }: { groups: UiSkillGroup[] }) {
  return (
    <ToolCard title="Skills">
      <div className="flex flex-col gap-3 px-1">
        {groups.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className="pb-1.5 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
              {g.title}
            </h3>
            <ul className="flex flex-wrap gap-1.5">
              {g.items.map((item) => (
                <li key={item} className={CHIP} style={chipStyle}>
                  {item}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </ToolCard>
  );
}

function TimelineList({ items }: { items: Array<{ title: string; status: string; when?: string }> }) {
  return (
    <ol className="relative ml-2 flex flex-col gap-3 border-l pl-4" style={{ borderColor: "var(--border-default)" }}>
      {items.map((item, i) => (
        <li key={`${item.title}-${i}`} className="relative">
          <span
            className="absolute top-1.5 -left-[21px] size-2.5 rounded-full"
            style={{ background: "var(--accent-violet)", boxShadow: "0 0 0 3px var(--chat-card)" }}
            aria-hidden="true"
          />
          {item.when && (
            <p className="text-xs font-semibold tabular-nums" style={{ color: "var(--accent-violet)" }}>
              {item.when}
            </p>
          )}
          <p className="text-sm font-medium leading-snug">{item.title}</p>
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            {item.status}
          </p>
        </li>
      ))}
    </ol>
  );
}

function TimelineCard({ timeline }: { timeline: UiTimeline }) {
  return (
    <ToolCard title="Project timeline">
      <div className="flex flex-col gap-3 px-1">
        {timeline.dated.length > 0 && <TimelineList items={timeline.dated} />}
        {timeline.dated.length === 0 && (
          <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
            The project cards show a status, not a date, so none can be placed in date order.
          </p>
        )}
        {timeline.undated.length > 0 && (
          <section aria-label="Undated">
            <h3 className="pb-2 text-xs font-semibold uppercase tracking-wide" style={{ color: "var(--text-secondary)" }}>
              Undated
            </h3>
            <TimelineList items={timeline.undated} />
          </section>
        )}
      </div>
    </ToolCard>
  );
}

function ResumeCard({ path, label }: { path: string; label: string }) {
  return (
    <ToolCard title="Resume" aside="PDF">
      <a
        href={path}
        target="_blank"
        rel="noopener"
        className={cn(ACTION, "w-full border-transparent")}
        style={{ background: "var(--chat-bubble-me)", color: "var(--chat-bubble-me-text)" }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 4v11M7 10l5 5 5-5M5 20h14" />
        </svg>
        {label}
      </a>
    </ToolCard>
  );
}

function AvailabilityCard({
  availability,
  disabled,
  send,
}: {
  availability: UiAvailability;
  disabled: boolean;
  send: (text: string) => void;
}) {
  const { earliest, freeInNext7Days, days } = availability;
  return (
    <ToolCard title="Availability" aside="Perth time, 30 min">
      <div className="flex flex-col gap-2 px-1 text-sm">
        {earliest ? (
          <p>
            <span style={{ color: "var(--text-secondary)" }}>Earliest: </span>
            <span className="font-medium tabular-nums">{earliest.replace(/\s*\(Perth time\)\s*$/i, "")}</span>
          </p>
        ) : (
          <p>No free times in the next 14 days.</p>
        )}
        <p style={{ color: "var(--text-secondary)" }}>
          {freeInNext7Days === 1 ? "1 free slot" : `${freeInNext7Days} free slots`} in the next 7 days
        </p>
        {days.length > 0 && (
          <ul className="flex flex-wrap gap-1.5" aria-label="Next days with free times">
            {days.map((d) => (
              <li key={d} className={CHIP} style={chipStyle}>
                {d}
              </li>
            ))}
          </ul>
        )}
        {earliest && (
          <Button className="mt-1 h-11 w-full" disabled={disabled} onClick={() => send("Show me free times")}>
            Pick a time
          </Button>
        )}
      </div>
    </ToolCard>
  );
}

function ArchitectureCard({ points }: { points: string[] }) {
  return (
    <ToolCard title="How this assistant works">
      <ul className="flex list-disc flex-col gap-1.5 pr-1 pl-5 text-sm leading-snug" style={{ color: "var(--text-secondary)" }}>
        {points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
    </ToolCard>
  );
}
