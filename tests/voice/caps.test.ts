import { describe, expect, it } from 'vitest';
import { VoiceCaps } from '@/lib/agent/voice/caps';

const T0 = Date.parse('2026-12-14T00:00:00Z');
const HOUR = 3_600_000;

describe('VoiceCaps', () => {
  it('allows two calls per visitor in 24 hours, then frees up as calls age out', () => {
    const caps = new VoiceCaps();
    expect(caps.reserve('a', T0)).toEqual({ ok: true });
    expect(caps.reserve('a', T0 + HOUR)).toEqual({ ok: true });
    expect(caps.reserve('a', T0 + 2 * HOUR)).toEqual({ ok: false, reason: 'visitor_daily_cap' });
    expect(caps.reserve('b', T0 + 2 * HOUR)).toEqual({ ok: true });
    expect(caps.reserve('a', T0 + 24 * HOUR - 1)).toEqual({ ok: false, reason: 'visitor_daily_cap' });
    expect(caps.reserve('a', T0 + 24 * HOUR)).toEqual({ ok: true });
  });

  it('allows ten 3 minute calls, 30 minutes, site-wide in 24 hours', () => {
    const caps = new VoiceCaps();
    for (let i = 0; i < 10; i++) expect(caps.reserve(`v${i}`, T0 + i)).toEqual({ ok: true });
    expect(caps.reserve('late', T0 + HOUR)).toEqual({ ok: false, reason: 'site_daily_cap' });
    expect(caps.reserve('late', T0 + 24 * HOUR)).toEqual({ ok: true });
    expect(caps.reserve('later', T0 + 24 * HOUR)).toEqual({ ok: false, reason: 'site_daily_cap' });
  });

  it('gives back only the released reservation', () => {
    const caps = new VoiceCaps();
    caps.reserve('a', T0);
    caps.reserve('a', T0 + 1);
    caps.release('b', T0);
    expect(caps.reserve('a', T0 + 2).ok).toBe(false);
    caps.release('a', T0 + 1);
    expect(caps.reserve('a', T0 + 2).ok).toBe(true);
  });
});
