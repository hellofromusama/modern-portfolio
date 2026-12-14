import { LIMITS, OWNER_TIMEZONE, type WorkingHours } from './config';
import type { BusyInterval } from './calendar/types';
import {
  addCalendarDays,
  formatSlotLabel,
  isoWeekday,
  wallClockIn,
  wallClockToUtc,
} from './time';

export interface Slot {
  /** ISO 8601 UTC instant. */
  start: string;
  end: string;
  /** Human label in the owner's timezone. */
  label: string;
}

export interface SlotOptions {
  now: Date;
  busy: BusyInterval[];
  hours: WorkingHours;
  timeZone?: string;
  slotMinutes?: number;
  horizonDays?: number;
  minNoticeHours?: number;
}

interface Range {
  s: number;
  e: number;
}

function toRanges(busy: BusyInterval[]): Range[] {
  const out: Range[] = [];
  for (const b of busy) {
    // Only start/end are read; anything else on the object is ignored.
    const s = Date.parse(b?.start);
    const e = Date.parse(b?.end);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) out.push({ s, e });
  }
  return out;
}

/** All free slots inside working hours, in chronological order. */
export function computeFreeSlots(opts: SlotOptions): Slot[] {
  const timeZone = opts.timeZone ?? OWNER_TIMEZONE;
  const slotMin = opts.slotMinutes ?? LIMITS.slotMinutes;
  const horizonDays = opts.horizonDays ?? LIMITS.horizonDays;
  const notice = (opts.minNoticeHours ?? 0) * 3_600_000;
  const earliest = opts.now.getTime() + notice;
  const latest = opts.now.getTime() + horizonDays * 86_400_000;
  const busy = toRanges(opts.busy);
  const slotMs = slotMin * 60_000;

  const today = wallClockIn(opts.now, timeZone);
  const slots: Slot[] = [];

  // One extra day covers the tail of the horizon after the timezone shift.
  for (let i = 0; i <= horizonDays + 1; i++) {
    const day = addCalendarDays(today.year, today.month, today.day, i);
    if (!opts.hours.days.includes(isoWeekday(day.year, day.month, day.day))) continue;
    for (
      let m = opts.hours.startMinute;
      m + slotMin <= opts.hours.endMinute;
      m += slotMin
    ) {
      const start = wallClockToUtc(day.year, day.month, day.day, Math.floor(m / 60), m % 60, timeZone);
      const s = start.getTime();
      const e = s + slotMs;
      if (s < earliest || e > latest) continue;
      if (busy.some((b) => b.s < e && b.e > s)) continue;
      slots.push({
        start: start.toISOString(),
        end: new Date(e).toISOString(),
        label: formatSlotLabel(start, timeZone),
      });
    }
  }
  return slots;
}

/** Keep the list short for the model: at most `perDay` evenly spread slots per day. */
export function summariseSlots(
  slots: Slot[],
  timeZone = OWNER_TIMEZONE,
  perDay: number = LIMITS.maxSlotsPerDay,
  max: number = LIMITS.maxSlotsReturned,
): Slot[] {
  const byDay = new Map<string, Slot[]>();
  for (const s of slots) {
    const w = wallClockIn(new Date(s.start), timeZone);
    const key = `${w.year}-${w.month}-${w.day}`;
    const list = byDay.get(key) ?? [];
    list.push(s);
    byDay.set(key, list);
  }
  const out: Slot[] = [];
  for (const list of byDay.values()) {
    if (list.length <= perDay) {
      out.push(...list);
    } else {
      for (let i = 0; i < perDay; i++) {
        out.push(list[Math.round((i * (list.length - 1)) / (perDay - 1))]);
      }
    }
  }
  return out.slice(0, max);
}

/** The slot object for `startIso` if (and only if) it is one of the free slots. */
export function findFreeSlot(slots: Slot[], startIso: string): Slot | undefined {
  const t = Date.parse(startIso);
  if (!Number.isFinite(t)) return undefined;
  return slots.find((s) => Date.parse(s.start) === t);
}

const NAIVE_LOCAL = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/;
const HAS_ZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function normaliseLabel(text: string): string {
  return text
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/perth time/g, '')
    .replace(/[,\s]+/g, ' ')
    .trim();
}

/**
 * Resolve what the model sent as `slot_start` to one of the free slots.
 * The chat history has no tool results, so on a later turn the model may only
 * know the label ("Wed 16 Dec, 11:30"). Accepted, in this order:
 *   1. an exact ISO instant with a zone (the copy from get_free_slots)
 *   2. a local date-time without a zone, read as owner time
 *   3. the slot label, with or without "(Perth time)"
 * Whatever matches must still be in `slots`, so nothing outside the free list
 * can ever be requested.
 */
export function resolveSlot(
  slots: Slot[],
  input: string,
  timeZone = OWNER_TIMEZONE,
): Slot | undefined {
  const text = input.trim();
  if (!text) return undefined;

  if (HAS_ZONE.test(text)) return findFreeSlot(slots, text);

  const naive = NAIVE_LOCAL.exec(text);
  if (naive) {
    const [, y, mo, d, h, mi] = naive.map(Number) as number[];
    const utc = wallClockToUtc(y, mo, d, h, mi, timeZone);
    return findFreeSlot(slots, utc.toISOString());
  }

  const wanted = normaliseLabel(text);
  if (!wanted) return undefined;
  const hits = slots.filter((s) => normaliseLabel(s.label) === wanted);
  return hits.length === 1 ? hits[0] : undefined;
}
