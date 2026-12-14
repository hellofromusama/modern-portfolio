import { OWNER_TIMEZONE } from './config';

// Pure helpers for the chat widget. Display only: the server re-validates every booking.

export interface UiSlot {
  start: string;
  label: string;
}

export interface SlotDay {
  key: string;
  heading: string;
  slots: Array<UiSlot & { time: string }>;
}

const dayKeyFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: OWNER_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const headingFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: OWNER_TIMEZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});
const timeFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: OWNER_TIMEZONE,
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function readSlots(output: unknown): UiSlot[] {
  const slots = (output as { slots?: unknown } | undefined)?.slots;
  if (!Array.isArray(slots)) return [];
  return slots.filter(
    (s): s is UiSlot =>
      typeof s?.start === 'string' && typeof s?.label === 'string' && !Number.isNaN(Date.parse(s.start)),
  );
}

/** Groups slots by Perth calendar day, in the order they arrive. Heading like "Tue 15 Dec". */
export function groupSlotsByDay(slots: UiSlot[]): SlotDay[] {
  const days = new Map<string, SlotDay>();
  for (const s of slots) {
    const at = new Date(s.start);
    const key = dayKeyFmt.format(at);
    let day = days.get(key);
    if (!day) {
      day = { key, heading: headingFmt.format(at).replace(/,/g, ''), slots: [] };
      days.set(key, day);
    }
    day.slots.push({ ...s, time: timeFmt.format(at).replace(/\s/g, ' ').toLowerCase() });
  }
  return [...days.values()];
}

export interface BookingDetails {
  name: string;
  email: string;
  topic?: string;
}

export const DEFAULT_TOPIC = 'General chat about working together';

/** One user message that carries everything request_booking needs. */
export function buildBookingMessage(slot: UiSlot, details: BookingDetails): string {
  const topic = details.topic?.trim() || DEFAULT_TOPIC;
  return [
    `Please request a call on ${slot.label.replace(/\s*\(Perth time\)\s*$/i, '')} (Perth time).`,
    `slot_start: ${slot.start}`,
    `Name: ${details.name.trim()}`,
    `Email: ${details.email.trim()}`,
    `Topic: ${topic}`,
  ].join('\n');
}

export const BOOKING_MESSAGE_PATTERN =
  /slot_start:\s*(\S+)\s*\nName:\s*(.+)\nEmail:\s*(\S+)\s*\nTopic:\s*(.+)/i;

export function isPendingBooking(output: unknown): output is { status: 'pending'; slot?: UiSlot } {
  return (output as { status?: unknown } | undefined)?.status === 'pending';
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Client-side form check. Mirrors the server limits loosely; the server is the authority. */
export function validateBookingDetails(d: BookingDetails): Partial<Record<keyof BookingDetails, string>> {
  const errors: Partial<Record<keyof BookingDetails, string>> = {};
  const name = d.name.trim();
  if (!name) errors.name = 'Add your name.';
  else if (name.length > 80) errors.name = 'Use 80 characters or fewer.';
  const email = d.email.trim();
  if (!EMAIL.test(email) || email.length > 254) errors.email = 'Add a valid email.';
  const topic = d.topic?.trim() ?? '';
  if (topic && topic.length < 5) errors.topic = 'Use at least 5 characters, or leave it empty.';
  else if (topic.length > 300) errors.topic = 'Use 300 characters or fewer.';
  return errors;
}
