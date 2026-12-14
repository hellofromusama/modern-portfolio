import { vi } from 'vitest';
import { MockCalendar, resetMockCalendar } from '@/lib/agent/calendar/mock';
import type { BusyInterval, EventWriter, FreeBusyReader } from '@/lib/agent/calendar/types';
import type { OwnerMessage, OwnerNotifier } from '@/lib/agent/notify/types';
import { SlidingWindowLimiter } from '@/lib/agent/rate-limit';
import type { AgentToolDeps } from '@/lib/agent/tools';

// Fixed clock: Monday 14 Dec 2026, 08:00 in Perth (00:00 UTC).
export const NOW = new Date('2026-12-14T00:00:00.000Z');
export const SECRET = 'test-secret-'.padEnd(48, 'x');

// Placeholder addresses are assembled at runtime so no address literal lives in the repo.
export const mail = (local: string, domain = 'example.test') => `${local}@${domain}`;
export const OWNER = mail('owner');
export const VISITOR = mail('visitor');

export class RecordingNotifier implements OwnerNotifier {
  readonly kind = 'console' as const;
  messages: OwnerMessage[] = [];
  async notifyOwner(m: OwnerMessage) {
    this.messages.push(m);
  }
}

/** Reader that also exposes a write spy, to prove the chat path never calls it. */
export function spyCalendar(busy: Array<BusyInterval & Record<string, unknown>> = []) {
  const createEvent = vi.fn<EventWriter['createEvent']>(async () => ({ created: true }));
  const reader: FreeBusyReader & Pick<EventWriter, 'createEvent'> = {
    kind: 'mock',
    getBusy: async () => busy,
    createEvent,
  };
  return { reader, createEvent };
}

export function toolDeps(overrides: Partial<AgentToolDeps> = {}) {
  const notifier = new RecordingNotifier();
  resetMockCalendar();
  const deps: AgentToolDeps = {
    calendar: new MockCalendar(),
    getNotifier: () => notifier,
    secret: SECRET,
    baseUrl: 'https://portfolio.example.test',
    clientKey: 'test-client',
    bookingPerIp: new SlidingWindowLimiter(3, 3_600_000),
    bookingGlobal: new SlidingWindowLimiter(20, 3_600_000),
    now: () => NOW,
    minNoticeHours: 12,
    ...overrides,
  };
  return { deps, notifier };
}

// A slot that the mock calendar leaves free: Tue 15 Dec 2026, 09:00 Perth.
export const FREE_SLOT = '2026-12-15T01:00:00.000Z';

export function execute<T>(t: unknown, input: unknown): Promise<T> {
  const fn = (t as { execute: (i: unknown, o: unknown) => Promise<T> }).execute;
  return fn(input, { toolCallId: 't', messages: [] });
}

/** Build a partial env for adapter factories without fighting ProcessEnv's required keys. */
export const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv;
