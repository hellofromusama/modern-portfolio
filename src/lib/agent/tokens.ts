import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

// Stateless signed tokens for the owner's confirm and decline links.
//   token = base64url(payload JSON) + "." + base64url(HMAC-SHA256(domain + payload))
// The payload is the booking request itself, so the server stores nothing.
// Domain separation: the action ("confirm" or "decline") is both a signed claim
// and part of the HMAC domain prefix, so a decline token never verifies as a
// confirm token and the reverse. The `aud` claim binds both to bookings, so the
// same secret cannot mint tokens for anything else.

export const TOKEN_AUDIENCE = 'booking-confirm' as const;
export type BookingAction = 'confirm' | 'decline';
const domainFor = (action: BookingAction) => `portfolio-agent:booking-${action}:v2.`;
export const MIN_SECRET_LENGTH = 32;

const claimsSchema = z.object({
  v: z.literal(2),
  aud: z.literal(TOKEN_AUDIENCE),
  action: z.enum(['confirm', 'decline']),
  id: z.string().regex(/^[0-9a-f]{32}$/),
  name: z.string().min(1).max(80),
  email: z.string().max(254).pipe(z.email()),
  topic: z.string().min(1).max(300),
  start: z.string().datetime(),
  end: z.string().datetime(),
  iat: z.number().int(),
  exp: z.number().int(),
});

export type BookingClaims = z.infer<typeof claimsSchema>;
export type NewBookingClaims = Pick<BookingClaims, 'name' | 'email' | 'topic' | 'start' | 'end'>;
export type SignedToken = { token: string; claims: BookingClaims };

export type VerifyResult =
  | { ok: true; claims: BookingClaims }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'invalid_claims' };

function mac(secret: string, action: BookingAction, payloadB64: string): Buffer {
  return createHmac('sha256', secret).update(domainFor(action) + payloadB64).digest();
}

function assertSecret(secret: string | undefined): asserts secret is string {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`AGENT_CONFIRM_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  }
}

function encode(payload: BookingClaims, secret: string): SignedToken {
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${payloadB64}.${mac(secret, payload.action, payloadB64).toString('base64url')}`, claims: payload };
}

function baseClaims(claims: NewBookingClaims, now: Date, ttlMinutes: number) {
  const iat = Math.floor(now.getTime() / 1000);
  // Never valid past the slot start.
  const exp = Math.min(iat + ttlMinutes * 60, Math.floor(Date.parse(claims.start) / 1000));
  return { v: 2 as const, aud: TOKEN_AUDIENCE, id: randomBytes(16).toString('hex'), ...claims, iat, exp };
}

export function signBookingToken(
  claims: NewBookingClaims,
  secret: string | undefined,
  now: Date,
  ttlMinutes: number,
  action: BookingAction = 'confirm',
): SignedToken {
  assertSecret(secret);
  return encode({ ...baseClaims(claims, now, ttlMinutes), action }, secret);
}

/** One confirm token and one decline token for the same booking id. */
export function signBookingTokenPair(
  claims: NewBookingClaims,
  secret: string | undefined,
  now: Date,
  ttlMinutes: number,
): { confirm: SignedToken; decline: SignedToken } {
  assertSecret(secret);
  const base = baseClaims(claims, now, ttlMinutes);
  return {
    confirm: encode({ ...base, action: 'confirm' }, secret),
    decline: encode({ ...base, action: 'decline' }, secret),
  };
}

export function verifyBookingToken(
  token: string | null | undefined,
  secret: string | undefined,
  now: Date,
  action: BookingAction = 'confirm',
): VerifyResult {
  assertSecret(secret);
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const [payloadB64, sigB64] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sigB64)) {
    return { ok: false, reason: 'malformed' };
  }

  const expected = mac(secret, action, payloadB64);
  const given = Buffer.from(sigB64, 'base64url');
  // Length check first: timingSafeEqual throws on unequal lengths.
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, reason: 'bad_signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const claims = claimsSchema.safeParse(parsed);
  if (!claims.success) return { ok: false, reason: 'invalid_claims' };
  // The HMAC domain already binds the action; this check is the second lock.
  if (claims.data.action !== action) return { ok: false, reason: 'invalid_claims' };
  if (Math.floor(now.getTime() / 1000) >= claims.data.exp) return { ok: false, reason: 'expired' };
  return { ok: true, claims: claims.data };
}
