import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

// A call session id is signed, not stored: the tool route may run on another
// serverless instance than the one that minted the token. The domain prefix keeps
// it apart from the booking tokens, which use the same secret.
const DOMAIN = 'voice-session.v1';
const MIN_SECRET = 32;

const sign = (body: string, secret: string) => createHmac('sha256', secret).update(`${DOMAIN}\u0000${body}`).digest();

export function hasSessionSecret(secret: string | undefined): secret is string {
  return !!secret && secret.length >= MIN_SECRET;
}

export function createVoiceSession(secret: string, expiresAt: number): string {
  const body = `${randomUUID()}.${expiresAt}`;
  return `${body}.${sign(body, secret).toString('base64url')}`;
}

/** The session's unique id, or null when it is unknown, forged or over. */
export function verifyVoiceSession(session: string, secret: string, now: number): string | null {
  const m = /^([0-9a-f-]{36})\.(\d{10,16})\.([\w-]{43})$/.exec(session);
  if (!m) return null;
  const given = Buffer.from(m[3], 'base64url');
  const expected = sign(`${m[1]}.${m[2]}`, secret);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  return Number(m[2]) > now ? m[1] : null;
}
