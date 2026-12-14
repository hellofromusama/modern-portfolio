import { after } from 'next/server';
import { hashedSessionId } from './telemetry-redact';

// Langfuse tracing switch and per-call settings for the assistant.
// This module has no OpenTelemetry imports: it stays cheap when tracing is off.
// The span processor itself lives in telemetry-setup.ts and is only loaded by
// src/instrumentation.ts when the flag is on.

export const AGENT_FUNCTION_ID = 'portfolio-agent';

/** On only when LANGFUSE_ENABLED is exactly "true" and both keys exist. */
export function isLangfuseEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LANGFUSE_ENABLED === 'true' && Boolean(env.LANGFUSE_PUBLIC_KEY) && Boolean(env.LANGFUSE_SECRET_KEY);
}

export type AgentTelemetryOptions =
  | { telemetry: { isEnabled: false } }
  | {
      telemetry: { isEnabled: true; functionId: string; includeRuntimeContext: { sessionId: true } };
      runtimeContext: { sessionId?: string };
    };

/**
 * Options spread into streamText. With the flag off, telemetry is explicitly
 * disabled for the call, which also silences the `ai:telemetry` tracing channel.
 * The IP is hashed here and never passed on.
 */
export function agentTelemetryOptions(ip: string, now: Date, env: NodeJS.ProcessEnv = process.env): AgentTelemetryOptions {
  if (!isLangfuseEnabled(env)) return { telemetry: { isEnabled: false } };
  const sessionId = hashedSessionId(ip, env.LANGFUSE_SESSION_SALT || env.AGENT_CONFIRM_SECRET, now);
  return {
    telemetry: { isEnabled: true, functionId: AGENT_FUNCTION_ID, includeRuntimeContext: { sessionId: true } },
    runtimeContext: sessionId ? { sessionId } : {},
  };
}

let flusher: (() => Promise<void>) | null = null;

/** Called once by telemetry-setup.ts after the span processor is registered. */
export function setTelemetryFlusher(fn: (() => Promise<void>) | null): void {
  flusher = fn;
}

export async function flushTelemetry(): Promise<void> {
  if (!flusher) return;
  try {
    await flusher();
  } catch {
    // Telemetry must never break a chat turn.
  }
}

/**
 * Flush spans after the response, including a streamed one, has finished.
 * Next.js `after()` runs once the stream is closed and, on Vercel, keeps the
 * function alive (waitUntil) until the flush resolves.
 */
export function scheduleTelemetryFlush(): void {
  if (!flusher) return;
  try {
    after(() => flushTelemetry());
  } catch {
    // Outside a Next.js request scope (unit tests, scripts): the caller flushes.
  }
}
