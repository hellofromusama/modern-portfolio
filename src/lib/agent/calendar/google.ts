import { createHash } from 'node:crypto';
import { OWNER_TIMEZONE } from '../config';
import { getAccessToken, SCOPE_EVENTS, SCOPE_FREEBUSY, type GoogleCredential } from './google-auth';
import type { BusyInterval, CreateEventResult, EventWriter, FreeBusyReader, NewEvent } from './types';

const API = 'https://www.googleapis.com/calendar/v3';

/** Reads busy intervals only, with the read-only free/busy scope. */
export class GoogleFreeBusyReader implements FreeBusyReader {
  readonly kind = 'google' as const;

  constructor(
    private readonly credential: GoogleCredential,
    private readonly calendarId: string,
  ) {}

  async getBusy(from: Date, to: Date): Promise<BusyInterval[]> {
    const token = await getAccessToken(this.credential, SCOPE_FREEBUSY);
    const res = await fetch(`${API}/freeBusy`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        timeMin: from.toISOString(),
        timeMax: to.toISOString(),
        timeZone: 'UTC',
        items: [{ id: this.calendarId }],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`freebusy request failed (${res.status})`);
    const json = (await res.json()) as {
      calendars?: Record<string, { busy?: Array<{ start?: string; end?: string }>; errors?: unknown[] }>;
    };
    const cal = json.calendars?.[this.calendarId];
    if (!cal || (cal.errors && cal.errors.length > 0)) throw new Error('freebusy calendar not readable');
    // Copy only start/end. The free/busy API returns nothing else, and this
    // keeps it that way even if the response shape ever grows.
    const out: BusyInterval[] = [];
    for (const b of cal.busy ?? []) {
      if (typeof b.start === 'string' && typeof b.end === 'string') out.push({ start: b.start, end: b.end });
    }
    return out;
  }
}

/**
 * Creates events with the events scope. Only the confirm route builds this.
 * No attendees are set and no invitations are sent.
 */
export class GoogleEventWriter implements EventWriter {
  readonly kind = 'google' as const;

  constructor(
    private readonly credential: GoogleCredential,
    private readonly calendarId: string,
  ) {}

  async createEvent(event: NewEvent): Promise<CreateEventResult> {
    const token = await getAccessToken(this.credential, SCOPE_EVENTS);
    const res = await fetch(`${API}/calendars/${encodeURIComponent(this.calendarId)}/events?sendUpdates=none`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Event ids allow a-v and 0-9 only: hex of a hash is valid and stable.
        id: createHash('sha256').update(event.id).digest('hex').slice(0, 40),
        summary: event.summary,
        description: event.description,
        start: { dateTime: event.start.toISOString(), timeZone: OWNER_TIMEZONE },
        end: { dateTime: event.end.toISOString(), timeZone: OWNER_TIMEZONE },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 409) return { created: false, reason: 'duplicate' };
    if (!res.ok) throw new Error(`event insert failed (${res.status})`);
    return { created: true };
  }
}
