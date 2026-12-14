import { describe, expect, it } from 'vitest';
import { parseWorkingHours } from '@/lib/agent/config';
import { MockCalendar } from '@/lib/agent/calendar/mock';
import { computeFreeSlots, findFreeSlot, resolveSlot, summariseSlots } from '@/lib/agent/slots';
import { addCalendarDays, isoWeekday, wallClockIn, wallClockToUtc } from '@/lib/agent/time';
import { NOW } from './helpers';

const hours = parseWorkingHours('09:00-17:00', '1,2,3,4,5');
const base = { now: NOW, hours, minNoticeHours: 0 };
// Perth is UTC+8: 09:00 Perth = 01:00Z.
const perth = (day: number, hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return wallClockToUtc(2026, 12, day, h, m, 'Australia/Perth').toISOString();
};

describe('timezone conversion', () => {
  it('converts Perth wall time to UTC', () => {
    expect(perth(15, '09:00')).toBe('2026-12-15T01:00:00.000Z');
    expect(perth(15, '00:30')).toBe('2026-12-14T16:30:00.000Z'); // previous UTC day
  });

  it('reads the Perth calendar date for an instant near midnight', () => {
    expect(wallClockIn(new Date('2026-12-14T15:59:00Z'), 'Australia/Perth')).toMatchObject({ day: 14, hour: 23 });
    expect(wallClockIn(new Date('2026-12-14T16:01:00Z'), 'Australia/Perth')).toMatchObject({ day: 15, hour: 0 });
  });

  it('is correct across a DST change in another zone (helper is zone-generic)', () => {
    // US clocks spring forward on 2026-03-08.
    expect(wallClockToUtc(2026, 3, 7, 9, 0, 'America/New_York').toISOString()).toBe('2026-03-07T14:00:00.000Z');
    expect(wallClockToUtc(2026, 3, 8, 9, 0, 'America/New_York').toISOString()).toBe('2026-03-08T13:00:00.000Z');
  });

  it('weekday and day arithmetic', () => {
    expect(isoWeekday(2026, 12, 14)).toBe(1);
    expect(isoWeekday(2026, 12, 20)).toBe(7);
    expect(addCalendarDays(2026, 12, 30, 3)).toEqual({ year: 2027, month: 1, day: 2 });
  });
});

describe('computeFreeSlots', () => {
  it('returns 30 minute slots inside working hours only', () => {
    const slots = computeFreeSlots({ ...base, busy: [] });
    expect(slots[0].start).toBe(perth(14, '09:00')); // Monday, now is 08:00 Perth
    expect(slots[0].end).toBe(perth(14, '09:30'));
    // Last slot of the day starts at 16:30, never at 17:00.
    expect(slots.some((s) => s.start === perth(14, '16:30'))).toBe(true);
    expect(slots.some((s) => s.start === perth(14, '17:00'))).toBe(false);
    expect(slots.every((s) => Date.parse(s.end) - Date.parse(s.start) === 30 * 60_000)).toBe(true);
  });

  it('skips weekends and honours the configured days', () => {
    const slots = computeFreeSlots({ ...base, busy: [] });
    const days = new Set(slots.map((s) => wallClockIn(new Date(s.start), 'Australia/Perth').day));
    expect(days.has(19) || days.has(20) || days.has(26) || days.has(27)).toBe(false);
    const monOnly = computeFreeSlots({ ...base, hours: parseWorkingHours('09:00-10:00', '1'), busy: [] });
    expect(monOnly.length).toBe(2 * 2); // Mon 14th and Mon 21st, two slots each
  });

  it('removes slots that overlap busy time, including partial overlaps', () => {
    const slots = computeFreeSlots({
      ...base,
      busy: [{ start: perth(14, '10:15'), end: perth(14, '10:45') }],
    });
    const starts = slots.map((s) => s.start);
    expect(starts).not.toContain(perth(14, '10:00'));
    expect(starts).not.toContain(perth(14, '10:30'));
    expect(starts).toContain(perth(14, '09:30'));
    expect(starts).toContain(perth(14, '11:00'));
  });

  it('keeps a slot that only touches a busy block', () => {
    const slots = computeFreeSlots({ ...base, busy: [{ start: perth(14, '10:00'), end: perth(14, '10:30') }] });
    const starts = slots.map((s) => s.start);
    expect(starts).toContain(perth(14, '09:30'));
    expect(starts).not.toContain(perth(14, '10:00'));
    expect(starts).toContain(perth(14, '10:30'));
  });

  it('handles busy blocks that span several days', () => {
    const slots = computeFreeSlots({ ...base, busy: [{ start: perth(14, '00:00'), end: perth(16, '23:00') }] });
    expect(slots[0].start).toBe(perth(17, '09:00'));
  });

  it('ignores malformed busy entries instead of failing', () => {
    const slots = computeFreeSlots({
      ...base,
      busy: [
        { start: 'nope', end: 'nope' },
        { start: perth(14, '12:00'), end: perth(14, '11:00') }, // end before start
        null as never,
      ],
    });
    expect(slots.length).toBeGreaterThan(100);
  });

  it('applies minimum notice', () => {
    const slots = computeFreeSlots({ ...base, minNoticeHours: 12, busy: [] });
    // Now is Mon 08:00 Perth; 12h notice means Monday 20:00, so first slot is Tuesday 09:00.
    expect(slots[0].start).toBe(perth(15, '09:00'));
  });

  it('stays inside the 14 day horizon', () => {
    const slots = computeFreeSlots({ ...base, busy: [] });
    const last = Date.parse(slots[slots.length - 1].end);
    expect(last).toBeLessThanOrEqual(NOW.getTime() + 14 * 86_400_000);
    expect(slots.some((s) => s.start === perth(28, '09:00'))).toBe(false); // day 14 starts at 08:00 so 09:00 is out
  });

  it('uses the Perth date when the server clock is already on the next UTC day', () => {
    // 2026-12-14T17:00Z is Tuesday 01:00 in Perth.
    const slots = computeFreeSlots({ ...base, now: new Date('2026-12-14T17:00:00Z'), busy: [] });
    expect(slots[0].start).toBe(perth(15, '09:00'));
  });

  it('labels slots in Perth time', () => {
    const slots = computeFreeSlots({ ...base, busy: [] });
    expect(slots[0].label).toBe('Mon 14 Dec, 09:00 (Perth time)');
  });

  it('works with the deterministic mock calendar', async () => {
    const busy = await new MockCalendar().getBusy(NOW, new Date(NOW.getTime() + 15 * 86_400_000));
    const starts = computeFreeSlots({ ...base, busy }).map((s) => s.start);
    expect(starts).not.toContain(perth(14, '10:00')); // daily 10:00-11:00 block
    expect(starts).not.toContain(perth(14, '14:00'));
    expect(starts).not.toContain(perth(16, '10:00')); // Wednesday 09:00-12:00 block
    expect(starts).toContain(perth(14, '09:00'));
    // Same input gives the same output.
    expect(computeFreeSlots({ ...base, busy }).map((s) => s.start)).toEqual(starts);
  });
});

describe('summariseSlots and findFreeSlot', () => {
  it('caps slots per day and keeps them in order', () => {
    const all = computeFreeSlots({ ...base, busy: [] });
    const few = summariseSlots(all);
    expect(few.length).toBeLessThan(all.length);
    const perDay = new Map<number, number>();
    for (const s of few) {
      const d = wallClockIn(new Date(s.start), 'Australia/Perth').day;
      perDay.set(d, (perDay.get(d) ?? 0) + 1);
    }
    expect(Math.max(...perDay.values())).toBeLessThanOrEqual(4);
  });

  it('resolves a label or a local time to a free slot, and nothing else', () => {
    const all = computeFreeSlots({ ...base, busy: [] });
    const nine = perth(15, '09:00');
    const label = all.find((s) => s.start === nine)!.label;
    expect(resolveSlot(all, nine)?.start).toBe(nine);
    expect(resolveSlot(all, '2026-12-15T09:00')?.start).toBe(nine);
    expect(resolveSlot(all, '2026-12-15 09:00:00')?.start).toBe(nine);
    expect(resolveSlot(all, label)?.start).toBe(nine);
    expect(resolveSlot(all, label.replace(/\s*\(.*\)/, ''))?.start).toBe(nine);
    expect(resolveSlot(all, label.toUpperCase())?.start).toBe(nine);
    for (const bad of ['', '   ', 'tomorrow', '2026-12-15T09:15', '2026-12-15T03:00', 'Tue 15 Dec', 'Tue 15 Dec, 09:15']) {
      expect(resolveSlot(all, bad), bad).toBeUndefined();
    }
    // A busy slot is never resolved, whatever form it comes in.
    const busy = [{ start: perth(15, '09:00'), end: perth(15, '09:30') }];
    const some = computeFreeSlots({ ...base, busy });
    expect(resolveSlot(some, nine)).toBeUndefined();
    expect(resolveSlot(some, '2026-12-15T09:00')).toBeUndefined();
    expect(resolveSlot(some, label)).toBeUndefined();
  });

  it('finds only exact free slot starts', () => {
    const all = computeFreeSlots({ ...base, busy: [] });
    expect(findFreeSlot(all, perth(15, '09:00'))?.start).toBe(perth(15, '09:00'));
    expect(findFreeSlot(all, perth(15, '09:15'))).toBeUndefined();
    expect(findFreeSlot(all, 'garbage')).toBeUndefined();
  });
});
