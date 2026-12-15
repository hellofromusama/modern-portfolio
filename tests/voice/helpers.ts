import { vi } from 'vitest';
import { SlidingWindowLimiter } from '@/lib/agent/rate-limit';
import { VoiceCaps } from '@/lib/agent/voice/caps';
import { VOICE_LIMITS } from '@/lib/agent/voice/config';
import type { VoiceRuntime } from '@/lib/agent/voice/handler';
import { NOW, SECRET } from '../agent/helpers';
import { makeRuntime } from '../agent/runtime-helpers';

export const KEY = 'real-key-must-never-leave-the-server';
export const TOKEN = 'auth_tokens/ephemeral-test-token';

export function voiceEnv() {
  vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', 'true');
  vi.stubEnv('AGENT_VOICE_ENABLED', 'true');
  vi.stubEnv('AGENT_CONFIRM_SECRET', SECRET);
  vi.stubEnv('AGENT_PUBLIC_BASE_URL', 'https://portfolio.example.test');
  vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', KEY);
  vi.stubEnv('VOICE_MODEL_ID', '');
  vi.stubEnv('VOICE_LIVE_API_VERSION', '');
  vi.stubEnv('VOICE_LIVE_ORIGIN', '');
}

export function makeVoiceRuntime() {
  const { runtime: agent, notifier } = makeRuntime(null);
  const clock = { now: NOW.getTime() };
  agent.now = () => new Date(clock.now);
  const mint = vi.fn<typeof fetch>(async () => Response.json({ name: TOKEN }));
  const runtime: VoiceRuntime = {
    agent,
    caps: new VoiceCaps(),
    mintLimiter: new SlidingWindowLimiter(VOICE_LIMITS.mintAttempts.limit, VOICE_LIMITS.mintAttempts.windowMs),
    toolLimiter: new SlidingWindowLimiter(VOICE_LIMITS.toolCallsPerCall, 210_000),
    fetch: mint,
  };
  return { runtime, notifier, clock, mint };
}

export const post = (path: string, body?: unknown, ip = '203.0.113.9') =>
  new Request(`https://portfolio.example.test/api/agent/voice/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
