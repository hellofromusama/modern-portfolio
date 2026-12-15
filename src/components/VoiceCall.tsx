"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { motion } from "motion/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BrowserCall } from "@/lib/agent/voice/client/browser-call";
import {
  INITIAL_CALL_STATE,
  PHASE_TEXT,
  formatCountdown,
  nextCallState,
  secondsLeft,
  shouldFallBack,
  type CallMode,
  type CallState,
  type EndReason,
  type VoiceSupport,
} from "@/lib/agent/voice/client/call-state";
import { LiveCall, type CallHooks } from "@/lib/agent/voice/client/live-call";
import type { Caption } from "@/lib/agent/voice/client/live-messages";

const LOW_TIME_SECONDS = 20;

interface Props {
  /** Created in the click handler, so mobile browsers allow sound. Null when only browser speech is available. */
  audio: AudioContext | null;
  support: VoiceSupport;
  reduce: boolean;
  /** State of the text agent, which answers when the call runs on browser speech. */
  chatBusy: boolean;
  chatReply: string;
  chatSend: (text: string) => void;
  /** The same slot and booking cards as the chat. `send` goes to whoever runs the call. */
  renderCards: (send: (text: string) => void) => ReactNode;
  onToolResult: (name: string, output: unknown) => void;
  onEnd: (reason: EndReason) => void;
}

export default function VoiceCall({ audio, support, reduce, chatBusy, chatReply, chatSend, renderCards, onToolResult, onEnd }: Props) {
  const [mode, setMode] = useState<CallMode>(audio ? "live" : "browser");
  const [state, setState] = useState<CallState>(INITIAL_CALL_STATE);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [muted, setMuted] = useState(false);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [left, setLeft] = useState<number | null>(null);
  const callRef = useRef<LiveCall | BrowserCall | null>(null);
  const endRef = useRef<HTMLButtonElement>(null);

  // The call outlives renders, so it always reaches the latest callbacks through this ref.
  const latest = useRef({ chatSend, onToolResult, onEnd, muted });
  useEffect(() => {
    latest.current = { chatSend, onToolResult, onEnd, muted };
  });

  useEffect(() => {
    let current = INITIAL_CALL_STATE;
    const hooks: CallHooks = {
      onEvent: (event) => {
        const next = nextCallState(current, event);
        if (next === current) return;
        current = next;
        if (next.phase !== "ended") return setState(next);
        if (mode === "live") void audio?.close();
        if (shouldFallBack(mode, next.reason, support)) {
          setState(INITIAL_CALL_STATE);
          setMode("browser");
        } else {
          latest.current.onEnd(next.reason);
        }
      },
      onCaption: setCaption,
      onToolResult: (name, output) => latest.current.onToolResult(name, output),
      onDeadline: setDeadline,
    };
    // Deferred one tick: a development double mount must not start two calls.
    const t = window.setTimeout(() => {
      const call =
        mode === "live" && audio ? new LiveCall(audio, hooks) : new BrowserCall(hooks, (text) => latest.current.chatSend(text));
      callRef.current = call;
      if (latest.current.muted) call.setMuted(true);
      call.start();
    }, 0);
    return () => {
      window.clearTimeout(t);
      callRef.current?.stop();
      callRef.current = null;
    };
  }, [mode, audio, support]);

  useEffect(() => {
    if (deadline === null) return;
    const tick = () => setLeft(secondsLeft(deadline, Date.now()));
    tick();
    const t = window.setInterval(tick, 250);
    return () => window.clearInterval(t);
  }, [deadline]);

  useEffect(() => endRef.current?.focus(), []);

  // Browser speech mode: pause while the text agent works, then read its reply aloud.
  const wasBusy = useRef(false);
  useEffect(() => {
    const call = callRef.current;
    if (call instanceof BrowserCall) {
      if (chatBusy && !wasBusy.current) call.hold();
      if (!chatBusy && wasBusy.current) call.say(chatReply);
    }
    wasBusy.current = chatBusy;
  }, [chatBusy, chatReply]);

  const sendFromCard = useCallback((text: string) => {
    const call = callRef.current;
    setCaption({ who: "you", text: text.split("\n")[0] });
    if (call instanceof LiveCall) call.sendText(text);
    else latest.current.chatSend(text);
  }, []);

  const phase = state.phase === "ended" ? "connecting" : state.phase;
  const cards = renderCards(sendFromCard);
  const low = left !== null && left <= LOW_TIME_SECONDS;

  return (
    <div data-voice-call={phase} className="flex min-h-0 flex-1 flex-col">
      <div className={cn("flex shrink-0 items-center px-4", cards ? "gap-3 py-3" : "flex-1 flex-col justify-center gap-5 py-6")}>
        <span className={cn("relative flex shrink-0 items-center justify-center", cards ? "size-11" : "size-28")} aria-hidden="true">
          <motion.span
            className="absolute inset-0 rounded-full"
            style={{ background: "var(--chat-accent-soft)" }}
            animate={!reduce && phase === "speaking" ? { scale: [1, 1.18, 1] } : { scale: 1 }}
            transition={!reduce && phase === "speaking" ? { duration: 1.1, repeat: Infinity, ease: "easeInOut" } : { duration: 0.2 }}
          />
          <VoiceBars active={phase === "speaking" && !reduce} large={!cards} />
        </span>
        <div className={cn("min-w-0", cards ? "flex flex-1 items-baseline justify-between gap-3" : "flex flex-col items-center gap-1")}>
          <p role="status" className={cn("font-semibold", cards ? "text-[15px]" : "text-xl")}>
            {muted && phase === "listening" ? "Muted" : PHASE_TEXT[phase]}
          </p>
          {left !== null && (
            <p
              role="timer"
              aria-label={`${left} seconds left in this call`}
              className="text-sm tabular-nums"
              style={{ color: low ? "var(--chat-error-text)" : "var(--text-secondary)" }}
            >
              {formatCountdown(left)} left
            </p>
          )}
        </div>
      </div>

      {cards && <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 text-[15px] leading-relaxed sm:text-sm">{cards}</div>}

      {/* With the phone keyboard up, the form needs this space more than the caption does. */}
      <div className="shrink-0 px-4 pt-3 pb-3 group-data-[keyboard=true]/sheet:hidden">
        {/* Fixed height, and bottom-aligned so the newest words stay visible. */}
        <div
          data-voice-caption
          className="flex h-[5.5rem] flex-col justify-end overflow-hidden rounded-[20px] px-4 py-2.5 text-[15px] leading-snug sm:text-sm"
          style={{ background: "var(--chat-bubble-ai)" }}
        >
          <p className={cn("break-words", !caption && "my-auto text-center")} style={caption ? undefined : { color: "var(--text-secondary)" }}>
            {caption && <span className="font-semibold">{caption.who === "you" ? "You: " : "Assistant: "}</span>}
            {caption ? caption.text : "Captions appear here."}
          </p>
        </div>
      </div>

      <div className="shrink-0 border-t px-4 pt-3 pb-3" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="flex gap-2">
          <Button
            variant="outline"
            className="flex-1"
            aria-pressed={muted}
            onClick={() => {
              callRef.current?.setMuted(!muted);
              setMuted(!muted);
            }}
          >
            <MicIcon off={muted} />
            {muted ? "Unmute" : "Mute"}
          </Button>
          <Button
            ref={endRef}
            className="flex-1 bg-[#dc2626] text-white"
            onClick={() => (callRef.current ? callRef.current.stop() : onEnd("hangup"))}
          >
            <HangUpIcon />
            End call
          </Button>
        </div>
        <p className="px-2 pt-2.5 text-center group-data-[keyboard=true]/sheet:hidden text-balance text-[11px] leading-snug" style={{ color: "var(--text-muted)" }}>
          This call is with an AI. {mode === "live" ? "Google processes the audio." : "Your browser's speech service processes the audio."} This
          site does not record it.
        </p>
      </div>
    </div>
  );
}

function VoiceBars({ active, large }: { active: boolean; large: boolean }) {
  return (
    <span className={cn("relative flex items-center", large ? "h-10 gap-1.5" : "h-4 gap-[3px]")}>
      {[0.45, 0.8, 1, 0.65, 0.4].map((h, i) => (
        <motion.span
          key={i}
          className={cn("h-full rounded-full", large ? "w-1.5" : "w-[3px]")}
          style={{ background: "var(--accent-violet)" }}
          initial={{ scaleY: h }}
          animate={active ? { scaleY: [h, 0.3, 1, h] } : { scaleY: h }}
          transition={active ? { duration: 0.9, repeat: Infinity, delay: i * 0.1, ease: "easeInOut" } : { duration: 0.2 }}
        />
      ))}
    </span>
  );
}

const iconProps = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

function MicIcon({ off }: { off: boolean }) {
  return (
    <svg {...iconProps}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      {off && <path d="M4 4l16 16" />}
    </svg>
  );
}

function HangUpIcon() {
  return (
    <svg {...iconProps} style={{ transform: "rotate(135deg)" }}>
      <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.8.6a2 2 0 0 1 1.7 2.1z" />
    </svg>
  );
}
