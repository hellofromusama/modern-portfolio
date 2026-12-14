import { OWNER_TIMEZONE } from '../config';
import { addCalendarDays, wallClockIn, wallClockToUtc } from '../time';
import type { BusyInterval, CreateEventResult, EventWriter, FreeBusyReader, NewEvent } from './types';

// Deterministic mock calendar for local dev and tests. The busy pattern depends
// only on the calendar date in the owner's timezone, never on randomness.
//   every day:   10:00-11:00 and 14:00-15:30 busy
//   Wednesdays:  09:00-12:00 busy as well
// Events "created" through the mock writer are kept in memory so a second
// confirm sees the slot as taken.

const store = globalThis as unknown as { __agentMockEvents?: Map<string, BusyInterval> };

function createdEvents(): Map<string, BusyInterval> {
  store.__agentMockEvents ??= new Map();
  return store.__agentMockEvents;
}

export function resetMockCalendar(): void {
  createdEvents().clear();
}

function patternBusy(from: Date, to: Date): BusyInterval[] {
  const out: BusyInterval[] = [];
  const first = wallClockIn(from, OWNER_TIMEZONE);
  const days = Math.ceil((to.getTime() - from.getTime()) / 86_400_000) + 2;
  for (let i = -1; i <= days; i++) {
    const d = addCalendarDays(first.year, first.month, first.day, i);
    const blocks: Array<[number, number, number, number]> = [
      [10, 0, 11, 0],
      [14, 0, 15, 30],
    ];
    const dow = new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
    if (dow === 3) blocks.push([9, 0, 12, 0]);
    for (const [sh, sm, eh, em] of blocks) {
      out.push({
        start: wallClockToUtc(d.year, d.month, d.day, sh, sm, OWNER_TIMEZONE).toISOString(),
        end: wallClockToUtc(d.year, d.month, d.day, eh, em, OWNER_TIMEZONE).toISOString(),
      });
    }
  }
  return out;
}

export class MockCalendar implements FreeBusyReader, EventWriter {
  readonly kind = 'mock' as const;

  async getBusy(from: Date, to: Date): Promise<BusyInterval[]> {
    return [...patternBusy(from, to), ...createdEvents().values()];
  }

  async createEvent(event: NewEvent): Promise<CreateEventResult> {
    const events = createdEvents();
    if (events.has(event.id)) return { created: false, reason: 'duplicate' };
    events.set(event.id, { start: event.start.toISOString(), end: event.end.toISOString() });
    // A fake Meet link so the success page can be checked locally. No invite is sent.
    return { created: true, meetLink: `https://meet.example.test/mock-${event.id.slice(0, 10)}` };
  }
}
