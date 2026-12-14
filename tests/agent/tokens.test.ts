import { describe, expect, it } from 'vitest';
import { signBookingToken, signBookingTokenPair, verifyBookingToken } from '@/lib/agent/tokens';
import { NOW, SECRET, VISITOR } from './helpers';

const claims = {
  name: 'Test Visitor',
  email: VISITOR,
  topic: 'Project discussion',
  start: '2026-12-15T01:00:00.000Z',
  end: '2026-12-15T01:30:00.000Z',
};

describe('booking token', () => {
  it('round-trips the request', () => {
    const { token } = signBookingToken(claims, SECRET, NOW, 60);
    const r = verifyBookingToken(token, SECRET, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.claims).toMatchObject(claims);
      expect(r.claims.aud).toBe('booking-confirm');
    }
  });

  it('rejects a changed payload (tampering)', () => {
    const { token } = signBookingToken(claims, SECRET, NOW, 60);
    const [payload, sig] = token.split('.');
    const forged = JSON.parse(Buffer.from(payload, 'base64url').toString());
    forged.start = '2026-12-16T01:00:00.000Z';
    const tampered = `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`;
    expect(verifyBookingToken(tampered, SECRET, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects a changed signature, a wrong secret and garbage', () => {
    const { token } = signBookingToken(claims, SECRET, NOW, 60);
    const [payload, sig] = token.split('.');
    // Flip the first char: the last base64url char carries padding bits, so A<->B there can decode to the same bytes.
    const flipped = (sig.startsWith('A') ? 'B' : 'A') + sig.slice(1);
    expect(verifyBookingToken(`${payload}.${flipped}`, SECRET, NOW).ok).toBe(false);
    expect(verifyBookingToken(token, 'another-secret-'.padEnd(48, 'y'), NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    for (const bad of ['', 'abc', 'a.b.c', '.', `${payload}.`, null, undefined, 'x'.repeat(5000)]) {
      expect(verifyBookingToken(bad as string, SECRET, NOW).ok).toBe(false);
    }
  });

  it('rejects a signature of the wrong length without throwing', () => {
    const { token } = signBookingToken(claims, SECRET, NOW, 60);
    const [payload] = token.split('.');
    expect(verifyBookingToken(`${payload}.AAAA`, SECRET, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('expires after the ttl', () => {
    const { token } = signBookingToken(claims, SECRET, NOW, 60);
    expect(verifyBookingToken(token, SECRET, new Date(NOW.getTime() + 59 * 60_000)).ok).toBe(true);
    expect(verifyBookingToken(token, SECRET, new Date(NOW.getTime() + 60 * 60_000))).toEqual({ ok: false, reason: 'expired' });
  });

  it('never outlives the slot start', () => {
    const early = { ...claims, start: new Date(NOW.getTime() + 10 * 60_000).toISOString() };
    const { claims: c } = signBookingToken(early, SECRET, NOW, 24 * 60);
    expect(c.exp).toBe(Math.floor(Date.parse(early.start) / 1000));
  });

  it('is single purpose: a token signed for another audience does not verify', async () => {
    const { createHmac } = await import('node:crypto');
    const payload = Buffer.from(
      JSON.stringify({ v: 1, aud: 'something-else', id: 'a'.repeat(32), ...claims, iat: 0, exp: 9_999_999_999 }),
    ).toString('base64url');
    // Even signed with the real secret and no domain prefix, it must not verify.
    const sig = createHmac('sha256', SECRET).update(payload).digest('base64url');
    expect(verifyBookingToken(`${payload}.${sig}`, SECRET, NOW).ok).toBe(false);
  });

  it('separates confirm and decline: neither token verifies as the other', () => {
    const { confirm, decline } = signBookingTokenPair(claims, SECRET, NOW, 60);
    expect(confirm.claims.id).toBe(decline.claims.id);
    expect(verifyBookingToken(confirm.token, SECRET, NOW, 'confirm').ok).toBe(true);
    expect(verifyBookingToken(decline.token, SECRET, NOW, 'decline').ok).toBe(true);
    expect(verifyBookingToken(decline.token, SECRET, NOW, 'confirm')).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyBookingToken(decline.token, SECRET, NOW)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(verifyBookingToken(confirm.token, SECRET, NOW, 'decline')).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('rejects a payload whose action claim was swapped, even with the signature recomputed for its domain', async () => {
    const { createHmac } = await import('node:crypto');
    const { decline } = signBookingTokenPair(claims, SECRET, NOW, 60);
    const body = JSON.parse(Buffer.from(decline.token.split('.')[0], 'base64url').toString());
    // A decline-claim payload signed under the confirm domain still fails: the claim must match.
    const payload = Buffer.from(JSON.stringify(body)).toString('base64url');
    const sig = createHmac('sha256', SECRET).update(`portfolio-agent:booking-confirm:v2.${payload}`).digest('base64url');
    expect(verifyBookingToken(`${payload}.${sig}`, SECRET, NOW, 'confirm')).toEqual({ ok: false, reason: 'invalid_claims' });
  });

  it('refuses an email that is not email-shaped', () => {
    const { token } = signBookingToken({ ...claims, email: 'not an email' }, SECRET, NOW, 60);
    expect(verifyBookingToken(token, SECRET, NOW)).toEqual({ ok: false, reason: 'invalid_claims' });
  });

  it('refuses short or missing secrets', () => {
    expect(() => signBookingToken(claims, 'short', NOW, 60)).toThrow();
    expect(() => signBookingToken(claims, undefined, NOW, 60)).toThrow();
    expect(() => verifyBookingToken('a.b', undefined, NOW)).toThrow();
  });
});
