import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

// Stateless signed token for the owner's confirm link.
//   token = base64url(payload JSON) + "." + base64url(HMAC-SHA256(domain + payload))
// The payload is the booking request itself, so the server stores nothing.
// Single purpose: the domain prefix and the `aud` claim both bind it to
// "booking-confirm", so the same secret cannot mint tokens for anything else.

export const TOKEN_AUDIENCE = 'booking-confirm';
const DOMAIN = 'portfolio-agent:booking-confirm:v1.';
export const MIN_SECRET_LENGTH = 32;

const claimsSchema = z.object({
  v: z.literal(1),
  aud: z.literal(TOKEN_AUDIENCE),
  id: z.string().regex(/^[0-9a-f]{32}$/),
  name: z.string().min(1).max(80),
  email: z.string().min(3).max(254),
  topic: z.string().min(1).max(300),
  start: z.string().datetime(),
  end: z.string().datetime(),
  iat: z.number().int(),
  exp: z.number().int(),
});

export type BookingClaims = z.infer<typeof claimsSchema>;
export type NewBookingClaims = Pick<BookingClaims, 'name' | 'email' | 'topic' | 'start' | 'end'>;

export type VerifyResult =
  | { ok: true; claims: BookingClaims }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'invalid_claims' };

function mac(secret: string, payloadB64: string): Buffer {
  return createHmac('sha256', secret).update(DOMAIN + payloadB64).digest();
}

function assertSecret(secret: string | undefined): asserts secret is string {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`AGENT_CONFIRM_SECRET must be at least ${MIN_SECRET_LENGTH} characters`);
  }
}

export function signBookingToken(
  claims: NewBookingClaims,
  secret: string | undefined,
  now: Date,
  ttlMinutes: number,
): { token: string; claims: BookingClaims } {
  assertSecret(secret);
  const iat = Math.floor(now.getTime() / 1000);
  // Never valid past the slot start.
  const exp = Math.min(iat + ttlMinutes * 60, Math.floor(Date.parse(claims.start) / 1000));
  const payload: BookingClaims = {
    v: 1,
    aud: TOKEN_AUDIENCE,
    id: randomBytes(16).toString('hex'),
    ...claims,
    iat,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${payloadB64}.${mac(secret, payloadB64).toString('base64url')}`, claims: payload };
}

export function verifyBookingToken(
  token: string | null | undefined,
  secret: string | undefined,
  now: Date,
): VerifyResult {
  assertSecret(secret);
  if (typeof token !== 'string' || token.length > 4096) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };
  const [payloadB64, sigB64] = parts;
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sigB64)) {
    return { ok: false, reason: 'malformed' };
  }

  const expected = mac(secret, payloadB64);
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
  if (Math.floor(now.getTime() / 1000) >= claims.data.exp) return { ok: false, reason: 'expired' };
  return { ok: true, claims: claims.data };
}
