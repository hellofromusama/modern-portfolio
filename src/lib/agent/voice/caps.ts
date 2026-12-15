import { VOICE_LIMITS } from './config';

const DAY_MS = 86_400_000;

export type CapReason = 'visitor_daily_cap' | 'site_daily_cap';
export type CapResult = { ok: true } | { ok: false; reason: CapReason };

/**
 * Daily caps on voice calls, over a sliding 24 hours.
 * Each call reserves its full three minutes, because only the browser knows when
 * a call really ended and the browser is not trusted.
 * In memory, so best effort on serverless: every warm instance keeps its own list.
 */
export class VoiceCaps {
  // Never longer than the site cap allows, so a plain list is enough.
  private calls: Array<{ visitor: string; at: number }> = [];

  reserve(visitor: string, now: number): CapResult {
    this.calls = this.calls.filter((c) => c.at > now - DAY_MS);
    if (this.calls.filter((c) => c.visitor === visitor).length >= VOICE_LIMITS.callsPerVisitorPerDay) {
      return { ok: false, reason: 'visitor_daily_cap' };
    }
    const usedSeconds = this.calls.length * VOICE_LIMITS.callSeconds;
    if (usedSeconds + VOICE_LIMITS.callSeconds > VOICE_LIMITS.siteMinutesPerDay * 60) {
      return { ok: false, reason: 'site_daily_cap' };
    }
    this.calls.push({ visitor, at: now });
    return { ok: true };
  }

  /** Give a reservation back when no token was minted, so no call can have happened. */
  release(visitor: string, now: number): void {
    const i = this.calls.findIndex((c) => c.visitor === visitor && c.at === now);
    if (i >= 0) this.calls.splice(i, 1);
  }
}
