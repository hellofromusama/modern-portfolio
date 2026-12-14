import { describe, expect, it } from 'vitest';
import { SlidingWindowLimiter, clientKey } from '@/lib/agent/rate-limit';

describe('SlidingWindowLimiter', () => {
  it('allows up to the limit, then blocks with a retry time', () => {
    const l = new SlidingWindowLimiter(3, 1000);
    expect([0, 100, 200].map((t) => l.check('a', t).allowed)).toEqual([true, true, true]);
    const blocked = l.check('a', 300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBe(700);
  });

  it('slides: old hits expire one by one', () => {
    const l = new SlidingWindowLimiter(2, 1000);
    l.check('a', 0);
    l.check('a', 600);
    expect(l.check('a', 900).allowed).toBe(false);
    expect(l.check('a', 1001).allowed).toBe(true); // the hit at t=0 left the window
    expect(l.check('a', 1002).allowed).toBe(false); // t=600 and t=1001 still count
  });

  it('keeps keys independent', () => {
    const l = new SlidingWindowLimiter(1, 1000);
    expect(l.check('a', 0).allowed).toBe(true);
    expect(l.check('b', 0).allowed).toBe(true);
    expect(l.check('a', 1).allowed).toBe(false);
  });

  it('bounds memory', () => {
    const l = new SlidingWindowLimiter(1, 1000, 10);
    for (let i = 0; i < 100; i++) l.check(`k${i}`, i);
    expect(l.size).toBeLessThanOrEqual(10);
  });

  it('reads the client key from proxy headers', () => {
    expect(clientKey(new Headers({ 'x-real-ip': '10.0.0.1' }))).toBe('10.0.0.1');
    expect(clientKey(new Headers({ 'x-forwarded-for': '10.0.0.2, 10.0.0.3' }))).toBe('10.0.0.2');
    expect(clientKey(new Headers())).toBe('unknown');
  });
});
