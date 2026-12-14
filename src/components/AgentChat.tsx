"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";

// The launcher is tiny and always present. The panel (chat SDK, motion, forms)
// loads only when the visitor first opens or hovers the launcher.
const loadPanel = () => import("./AgentChatPanel");
const AgentChatPanel = dynamic(loadPanel, { ssr: false });

export default function AgentChat() {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open && wasOpen.current) launcherRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button
        ref={launcherRef}
        type="button"
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
        onPointerEnter={() => void loadPanel()}
        onFocus={() => void loadPanel()}
        aria-expanded={open}
        aria-controls="agent-chat-panel"
        aria-haspopup="dialog"
        data-float="chat"
        className="float-chat flex h-12 items-center gap-2 rounded-full border px-4 text-sm font-medium backdrop-blur-xl cursor-pointer shadow-[0_8px_24px_-8px_rgba(0,0,0,0.45)] transition-[transform,border-color,opacity] duration-150 active:scale-[0.97] hover:[border-color:var(--border-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-blue)] focus-visible:ring-offset-2 focus-visible:ring-offset-transparent motion-reduce:transition-none motion-reduce:active:scale-100 font-[family-name:var(--font-geist-sans)]"
        style={{
          background: "var(--chat-surface)",
          borderColor: "var(--border-default)",
          color: "var(--text-primary)",
          visibility: open ? "hidden" : "visible",
        }}
      >
        <span className="relative flex size-6 items-center justify-center rounded-full" style={{ background: "var(--chat-accent-soft)" }} aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: "var(--accent-violet)" }}>
            <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8L12 3z" />
          </svg>
          <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-[var(--chat-surface)]" style={{ background: "#22c55e" }} />
        </span>
        <span>Ask my AI assistant</span>
      </button>
      {mounted && <AgentChatPanel open={open} onClose={close} />}
    </>
  );
}
