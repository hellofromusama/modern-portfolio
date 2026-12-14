// Central, typed access to the portfolio agent's env vars and hard limits.
// Values are read lazily so tests and route handlers see the current env.

export const OWNER_TIMEZONE = 'Australia/Perth';
export const PUBLIC_LOCATION = 'Perth, Australia, open to Sydney';

export const LIMITS = {
  maxMessages: 20,
  maxUserChars: 1000,
  maxAssistantChars: 4000,
  maxTotalChars: 12000,
  maxBodyBytes: 48 * 1024,
  maxOutputTokens: 512,
  maxSteps: 4,
  requestTimeoutMs: 25_000,
  chatPerIp: { limit: 20, windowMs: 10 * 60 * 1000 },
  bookingPerIp: { limit: 3, windowMs: 60 * 60 * 1000 },
  bookingGlobal: { limit: 20, windowMs: 60 * 60 * 1000 },
  confirmPerIp: { limit: 30, windowMs: 10 * 60 * 1000 },
  slotMinutes: 30,
  horizonDays: 14,
  maxSlotsPerDay: 8,
  maxSlotsReturned: 40,
} as const;

export function isAgentEnabled(): boolean {
  return process.env.NEXT_PUBLIC_AGENT_ENABLED === 'true';
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === 'production';
}

export interface WorkingHours {
  startMinute: number;
  endMinute: number;
  /** ISO weekdays, 1 = Monday ... 7 = Sunday. */
  days: number[];
}

const DEFAULT_HOURS: WorkingHours = { startMinute: 9 * 60, endMinute: 17 * 60, days: [1, 2, 3, 4, 5] };

export function parseWorkingHours(hours?: string, days?: string): WorkingHours {
  const result: WorkingHours = { ...DEFAULT_HOURS, days: [...DEFAULT_HOURS.days] };
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec((hours ?? '').trim());
  if (m) {
    const start = Number(m[1]) * 60 + Number(m[2]);
    const end = Number(m[3]) * 60 + Number(m[4]);
    if (start < end && end <= 24 * 60 && Number(m[2]) < 60 && Number(m[4]) < 60) {
      result.startMinute = start;
      result.endMinute = end;
    }
  }
  const parsedDays = (days ?? '')
    .split(',')
    .map((d) => Number(d.trim()))
    .filter((d) => Number.isInteger(d) && d >= 1 && d <= 7);
  if (parsedDays.length > 0) result.days = [...new Set(parsedDays)].sort();
  return result;
}

export function getWorkingHours(): WorkingHours {
  return parseWorkingHours(process.env.AGENT_WORKING_HOURS, process.env.AGENT_WORKING_DAYS);
}

export function getMinNoticeHours(): number {
  const n = Number(process.env.AGENT_MIN_NOTICE_HOURS);
  return Number.isFinite(n) && n >= 0 && n <= 168 ? n : 12;
}

export function getTokenTtlMinutes(): number {
  const n = Number(process.env.AGENT_TOKEN_TTL_MINUTES);
  // Short expiry: default 24h, never more than 72h.
  return Number.isFinite(n) && n >= 5 && n <= 72 * 60 ? Math.floor(n) : 24 * 60;
}

export function getModelId(): string {
  return process.env.AGENT_MODEL_ID?.trim() || 'gemini-flash-latest';
}
