import { MockLanguageModelV4 } from 'ai/test';
import { vi } from 'vitest';
import { MockCalendar } from '@/lib/agent/calendar/mock';
import { LIMITS } from '@/lib/agent/config';
import { SlidingWindowLimiter } from '@/lib/agent/rate-limit';
import type { AgentRuntime } from '@/lib/agent/runtime';
import { NOW, RecordingNotifier } from './helpers';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
type Script = Array<Array<Record<string, unknown>>>;

/** A model that plays back one scripted step per call. */
export function scriptedModel(script: Script) {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async () => {
      const chunks = script[Math.min(call++, script.length - 1)];
      return { stream: new ReadableStream({ start(c) { chunks.forEach((x) => c.enqueue(x as never)); c.close(); } }) };
    },
  });
}
export const text = (t: string) => [
  { type: 'text-start', id: 't' },
  { type: 'text-delta', id: 't', delta: t },
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
];
export const toolCall = (toolName: string, input: unknown) => [
  { type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) },
  { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
];

export function makeRuntime(model: MockLanguageModelV4 | null) {
  const notifier = new RecordingNotifier();
  const writes = vi.fn();
  const calendar = new MockCalendar();
  const runtime: AgentRuntime = {
    getModel: async () => model,
    getCalendar: () => calendar,
    getNotifier: () => notifier,
    chatLimiter: new SlidingWindowLimiter(LIMITS.chatPerIp.limit, 1000),
    bookingPerIpLimiter: new SlidingWindowLimiter(3, 3_600_000),
    bookingGlobalLimiter: new SlidingWindowLimiter(20, 3_600_000),
    confirmLimiter: new SlidingWindowLimiter(30, 1000),
    now: () => NOW,
  };
  return { runtime, notifier, writes };
}

export const chat = (messages: unknown[], headers: Record<string, string> = {}) =>
  new Request('https://portfolio.example.test/api/agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9', ...headers },
    body: JSON.stringify({ messages }),
  });
export const userMsg = (t: string) => ({ id: 'u', role: 'user', parts: [{ type: 'text', text: t }] });

