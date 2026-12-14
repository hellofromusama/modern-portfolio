// Calendar adapter contracts. Reading and writing are separate interfaces on
// purpose: the chat route and tools only ever receive a FreeBusyReader, so
// they cannot write to the calendar. Only the confirm route builds an EventWriter.

export interface BusyInterval {
  /** ISO 8601 instant, UTC. */
  start: string;
  end: string;
}

export interface FreeBusyReader {
  readonly kind: 'google' | 'mock';
  /** Busy intervals only. Implementations must drop every other field. */
  getBusy(from: Date, to: Date): Promise<BusyInterval[]>;
}

export interface NewEvent {
  /** Deterministic id so a repeated confirm cannot create a duplicate. */
  id: string;
  start: Date;
  end: Date;
  summary: string;
  description: string;
  /** The visitor. Invited only from the confirm route, after the owner confirms. */
  attendee: { email: string; name: string };
}

export type CreateEventResult =
  | { created: true; meetLink?: string; htmlLink?: string }
  | { created: false; reason: 'duplicate' };

export interface EventWriter {
  readonly kind: 'google' | 'mock';
  createEvent(event: NewEvent): Promise<CreateEventResult>;
}
