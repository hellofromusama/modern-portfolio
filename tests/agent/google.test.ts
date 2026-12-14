import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { adapterMode, getFreeBusyReader } from '@/lib/agent/calendar';
import { GoogleEventWriter, GoogleFreeBusyReader } from '@/lib/agent/calendar/google';
import { SCOPE_EVENTS, SCOPE_FREEBUSY, buildServiceAccountAssertion, type GoogleCredential } from '@/lib/agent/calendar/google-auth';
import { getEventWriter } from '@/lib/agent/calendar/writer';
import { MockCalendar } from '@/lib/agent/calendar/mock';
import { env, mail } from './helpers';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const cred: GoogleCredential = { type: 'service-account', email: mail('svc', 'example.test'), privateKey };

function stubFetch() {
  const calls: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  vi.stubGlobal('fetch', async (url: string, init: { body: string | URLSearchParams; headers?: Record<string, string> }) => {
    calls.push({ url, body: String(init.body), headers: init.headers ?? {} });
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: `tok-${calls.length}`, expires_in: 3600 }));
    if (url.includes('freeBusy')) {
      return new Response(
        JSON.stringify({
          calendars: { cal1: { busy: [{ start: '2026-12-15T02:00:00Z', end: '2026-12-15T03:00:00Z', summary: 'SECRET' }] } },
        }),
      );
    }
    return new Response('{}', { status: 200 });
  });
  return calls;
}
afterEach(() => vi.unstubAllGlobals());

const claimsOf = (body: string) => {
  const assertion = new URLSearchParams(body).get('assertion')!;
  return JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString());
};

describe('google adapter', () => {
  it('reads busy time with the read-only free/busy scope and keeps only start and end', async () => {
    const calls = stubFetch();
    const busy = await new GoogleFreeBusyReader({ ...cred, email: mail('read', 'example.test') }, 'cal1').getBusy(new Date(), new Date());
    expect(busy).toEqual([{ start: '2026-12-15T02:00:00Z', end: '2026-12-15T03:00:00Z' }]);
    expect(JSON.stringify(busy)).not.toContain('SECRET');
    expect(claimsOf(calls[0].body).scope).toBe(SCOPE_FREEBUSY);
    expect(SCOPE_FREEBUSY).toMatch(/calendar\.freebusy$/);
    expect(calls.filter((c) => c.url.includes('/events'))).toHaveLength(0);
  });

  it('writer uses its own events scope and sends no attendees or invitations', async () => {
    const calls = stubFetch();
    const w = new GoogleEventWriter({ ...cred, email: mail('write', 'example.test') }, 'cal1');
    const out = await w.createEvent({
      id: 'a'.repeat(32),
      start: new Date('2026-12-15T01:00:00Z'),
      end: new Date('2026-12-15T01:30:00Z'),
      summary: 's',
      description: 'd',
    });
    expect(out).toEqual({ created: true });
    expect(claimsOf(calls[0].body).scope).toBe(SCOPE_EVENTS);
    const insert = calls.find((c) => c.url.includes('/events'))!;
    expect(insert.url).toContain('sendUpdates=none');
    expect(JSON.parse(insert.body)).not.toHaveProperty('attendees');
    expect(JSON.parse(insert.body).id).toMatch(/^[0-9a-f]{40}$/);
  });

  it('signs a verifiable RS256 assertion', () => {
    const jwt = buildServiceAccountAssertion('svc', privateKey, SCOPE_FREEBUSY, 1000);
    const [h, c] = jwt.split('.');
    expect(JSON.parse(Buffer.from(h, 'base64url').toString()).alg).toBe('RS256');
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toMatchObject({ scope: SCOPE_FREEBUSY, iat: 1000, exp: 4600 });
  });

  it('defaults to the mock adapter when Google env is absent', () => {
    expect(adapterMode(env({}))).toBe('mock');
    expect(getFreeBusyReader(env({}))).toBeInstanceOf(MockCalendar);
    expect(getEventWriter(env({}))).toBeInstanceOf(MockCalendar);
  });

  it('refuses a half-configured Google setup instead of falling back to the mock writer', () => {
    const vars = env({
      GOOGLE_OAUTH_CLIENT_ID: 'id',
      GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
      GOOGLE_OAUTH_REFRESH_TOKEN: 'read-token',
      GOOGLE_CALENDAR_ID: 'cal1',
    });
    expect(adapterMode(vars)).toBe('google');
    expect(getFreeBusyReader(vars)).toBeInstanceOf(GoogleFreeBusyReader);
    expect(() => getEventWriter(vars)).toThrow(/write credentials/);
  });
});
