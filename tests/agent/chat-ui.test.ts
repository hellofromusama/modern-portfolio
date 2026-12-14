import { describe, expect, it } from 'vitest';
import {
  BOOKING_MESSAGE_PATTERN,
  DEFAULT_TOPIC,
  buildBookingMessage,
  groupSlotsByDay,
  isPendingBooking,
  readSlots,
  validateBookingDetails,
} from '@/lib/agent/chat-ui';
import { resolveSlot } from '@/lib/agent/slots';

// Perth is UTC+8 all year.
const s = (iso: string, label = 'x') => ({ start: iso, label });

describe('chat widget slot helpers', () => {
  it('groups slots by Perth day with a short heading and Perth times', () => {
    const days = groupSlotsByDay([
      s('2026-12-15T01:00:00.000Z'), // Tue 15 Dec 09:00 Perth
      s('2026-12-15T01:30:00.000Z'),
      s('2026-12-15T17:00:00.000Z'), // Wed 16 Dec 01:00 Perth
    ]);
    expect(days.map((d) => d.heading)).toEqual(['Tue 15 Dec', 'Wed 16 Dec']);
    expect(days[0].slots.map((x) => x.time)).toEqual(['9:00 am', '9:30 am']);
    expect(days[1].slots).toHaveLength(1);
  });

  it('reads only well formed slots from a tool result', () => {
    expect(readSlots({ slots: [s('2026-12-15T01:00:00.000Z'), { start: 'nope', label: 'x' }, { label: 'y' }] })).toHaveLength(1);
    expect(readSlots(undefined)).toEqual([]);
    expect(readSlots({ status: 'error' })).toEqual([]);
  });

  it('builds one booking message the server can resolve back to the exact slot', () => {
    const slot = { start: '2026-12-15T01:00:00.000Z', label: 'Tue 15 Dec, 09:00', end: '2026-12-15T01:30:00.000Z' };
    const msg = buildBookingMessage(slot, { name: ' Ada ', email: 'ada@example.com', topic: '' });
    const m = BOOKING_MESSAGE_PATTERN.exec(msg)!;
    expect(m[1]).toBe(slot.start);
    expect(m[2]).toBe('Ada');
    expect(m[3]).toBe('ada@example.com');
    expect(m[4]).toBe(DEFAULT_TOPIC);
    expect(resolveSlot([slot], m[1])?.start).toBe(slot.start);
  });

  it('validates the booking form', () => {
    expect(validateBookingDetails({ name: 'Ada', email: 'ada@example.com' })).toEqual({});
    const bad = validateBookingDetails({ name: ' ', email: 'nope', topic: 'hi' });
    expect(Object.keys(bad).sort()).toEqual(['email', 'name', 'topic']);
  });

  it('detects a pending booking result only', () => {
    expect(isPendingBooking({ status: 'pending' })).toBe(true);
    expect(isPendingBooking({ status: 'rejected' })).toBe(false);
    expect(isPendingBooking(undefined)).toBe(false);
  });
});
