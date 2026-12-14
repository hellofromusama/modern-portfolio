import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MockCalendar, resetMockCalendar } from '@/lib/agent/calendar/mock';
import type { EventWriter } from '@/lib/agent/calendar/types';
import { handleConfirmGet, handleConfirmPost, handleDeclineGet, type ConfirmDeps } from '@/lib/agent/confirm';
import { SlidingWindowLimiter } from '@/lib/agent/rate-limit';
import { signBookingToken, signBookingTokenPair } from '@/lib/agent/tokens';
import { FREE_SLOT, NOW, SECRET, VISITOR, mail } from './helpers';

const claims = {
  name: 'Test <b>Visitor</b>',
  email: VISITOR,
  topic: 'Talk about a project',
  start: FREE_SLOT,
  end: '2026-12-15T01:30:00.000Z',
};
const mint = (over: Partial<typeof claims> = {}, ttl = 60) =>
  signBookingToken({ ...claims, ...over }, SECRET, NOW, ttl).token;

function deps(over: Partial<ConfirmDeps> = {}) {
  const writer = new MockCalendar();
  const createEvent = vi.spyOn(writer, 'createEvent');
  const d: ConfirmDeps = {
    secret: SECRET,
    reader: writer,
    getWriter: () => writer as EventWriter,
    limiter: new SlidingWindowLimiter(100, 1000),
    now: () => NOW,
    ...over,
  };
  return { d, createEvent };
}
const get = (token: string | null) =>
  new Request(`https://portfolio.example.test/api/agent/confirm${token === null ? '' : `?token=${encodeURIComponent(token)}`}`);
const post = (token: string | null) => {
  const body = new URLSearchParams();
  if (token !== null) body.set('token', token);
  return new Request('https://portfolio.example.test/api/agent/confirm', { method: 'POST', body });
};

beforeEach(() => resetMockCalendar());

describe('confirm page (GET)', () => {
  it('shows the request with a POST form and writes nothing', async () => {
    const { d, createEvent } = deps();
    const res = await handleConfirmGet(get(mint()), d);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('<form method="post"');
    expect(html).toContain('Tue 15 Dec, 09:00 (Perth time)');
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('escapes visitor text', async () => {
    const html = await (await handleConfirmGet(get(mint()), deps().d)).text();
    expect(html).toContain('Test &lt;b&gt;Visitor&lt;/b&gt;');
    expect(html).not.toContain('<b>Visitor</b>');
  });

  it('sets owner-page security headers', async () => {
    const res = await handleConfirmGet(get(mint()), deps().d);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).toContain('<meta name="referrer" content="no-referrer">');
    expect(res.headers.get('x-robots-tag')).toContain('noindex');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it.each([
    ['missing token', null, 400],
    ['garbage', 'abc.def', 400],
  ])('rejects %s', async (_l, token, status) => {
    const { d, createEvent } = deps();
    const res = await handleConfirmGet(get(token), d);
    expect(res.status).toBe(status);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('rejects tampered and expired tokens', async () => {
    const t = mint();
    const [p, s] = t.split('.');
    const forged = JSON.parse(Buffer.from(p, 'base64url').toString());
    forged.email = mail('attacker');
    const tampered = `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${s}`;
    expect((await handleConfirmGet(get(tampered), deps().d)).status).toBe(400);
    const late = deps({ now: () => new Date(NOW.getTime() + 2 * 3_600_000) });
    expect((await handleConfirmGet(get(t), late.d)).status).toBe(410);
  });

  it('fails closed without a secret', async () => {
    expect((await handleConfirmGet(get(mint()), deps({ secret: undefined }).d)).status).toBe(503);
  });
});

describe('confirm action (POST)', () => {
  it('creates the event after an explicit POST with a valid token', async () => {
    const { d, createEvent } = deps();
    const res = await handleConfirmPost(post(mint()), d);
    expect(res.status).toBe(200);
    expect(createEvent).toHaveBeenCalledTimes(1);
    const event = createEvent.mock.calls[0][0];
    expect(event.start.toISOString()).toBe(FREE_SLOT);
    expect(event.end.toISOString()).toBe(claims.end);
    expect(event.attendee).toEqual({ email: VISITOR, name: claims.name });
  });

  it('shows the Meet link and who Google invited, escaped', async () => {
    const writer: EventWriter = {
      kind: 'google',
      createEvent: async () => ({ created: true, meetLink: 'https://meet.example.test/a"b<c', htmlLink: 'https://calendar.example.test/e' }),
    };
    const { d } = deps({ getWriter: () => writer });
    const html = await (await handleConfirmPost(post(mint()), d)).text();
    expect(html).toContain(`Google sent the invitation to ${VISITOR}.`);
    expect(html).toContain('https://meet.example.test/a&quot;b&lt;c');
    expect(html).not.toContain('a"b<c');
    expect(html).toContain('Test &lt;b&gt;Visitor&lt;/b&gt;');
    expect(html).not.toContain('<b>Visitor</b>');
  });

  it('says plainly that the mock calendar sent no invitation', async () => {
    const html = await (await handleConfirmPost(post(mint()), deps().d)).text();
    expect(html).toContain('Mock calendar: no invitation was sent.');
    expect(html).toContain('https://meet.example.test/mock-');
  });

  it('refuses a decline token on the confirm endpoint', async () => {
    const { d, createEvent } = deps();
    const { decline } = signBookingTokenPair(claims, SECRET, NOW, 60);
    expect((await handleConfirmPost(post(decline.token), d)).status).toBe(400);
    expect((await handleConfirmGet(get(decline.token), d)).status).toBe(400);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('re-checks the slot at confirm time', async () => {
    const { d, createEvent } = deps();
    const t = mint();
    // Something else takes the slot between request and confirm.
    await new MockCalendar().createEvent({
      id: 'other',
      start: new Date(FREE_SLOT),
      end: new Date(claims.end),
      summary: 's',
      description: 'd',
      attendee: { email: mail('guest'), name: 'Guest' },
    });
    const res = await handleConfirmPost(post(t), d);
    expect(res.status).toBe(409);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('a second confirm of the same token books nothing', async () => {
    const { d, createEvent } = deps();
    const t = mint();
    expect((await handleConfirmPost(post(t), d)).status).toBe(200);
    expect((await handleConfirmPost(post(t), d)).status).toBe(409);
    expect(createEvent).toHaveBeenCalledTimes(1);
  });

  it('refuses a slot outside working hours even with a valid signature', async () => {
    const { d, createEvent } = deps();
    const t = mint({ start: '2026-12-14T19:00:00.000Z', end: '2026-12-14T19:30:00.000Z' }, 600);
    // Move the clock so the token is not already past its start.
    const res = await handleConfirmPost(post(t), { ...d, now: () => new Date('2026-12-14T09:00:00Z') });
    expect(res.status).toBe(409);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('rejects missing, tampered, expired and past-slot requests', async () => {
    const { d, createEvent } = deps();
    expect((await handleConfirmPost(post(null), d)).status).toBe(400);
    expect((await handleConfirmPost(post('a.b'), d)).status).toBe(400);
    const t = mint();
    expect((await handleConfirmPost(post(t), { ...d, now: () => new Date(NOW.getTime() + 3 * 3_600_000) })).status).toBe(410);
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('reports a calendar failure and books nothing', async () => {
    const { d } = deps({
      getWriter: () => ({ kind: 'google', createEvent: async () => { throw new Error('boom'); } }),
    });
    const res = await handleConfirmPost(post(mint()), d);
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain('boom');
  });

  it('rate limits the endpoint', async () => {
    const { d } = deps({ limiter: new SlidingWindowLimiter(1, 1000) });
    await handleConfirmGet(get(mint()), d);
    expect((await handleConfirmGet(get(mint()), d)).status).toBe(429);
  });
});

describe('decline (GET)', () => {
  const dget = (token: string | null) =>
    new Request(`https://portfolio.example.test/api/agent/decline${token === null ? '' : `?token=${encodeURIComponent(token)}`}`);

  it('shows a page and makes no calendar call', async () => {
    const { d, createEvent } = deps();
    const getBusy = vi.spyOn(d.reader, 'getBusy');
    const getWriter = vi.fn(d.getWriter);
    const { decline } = signBookingTokenPair(claims, SECRET, NOW, 60);
    const res = await handleDeclineGet(dget(decline.token), { ...d, getWriter } as ConfirmDeps);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('Request declined');
    expect(html).toContain('nothing was sent to the visitor');
    expect(html).toContain('Test &lt;b&gt;Visitor&lt;/b&gt;');
    expect(html).not.toContain('<form');
    expect(createEvent).not.toHaveBeenCalled();
    expect(getBusy).not.toHaveBeenCalled();
    expect(getWriter).not.toHaveBeenCalled();
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('refuses a confirm token', async () => {
    const { d } = deps();
    const res = await handleDeclineGet(dget(mint()), d);
    expect(res.status).toBe(400);
    expect(await res.text()).toContain('This decline link is not valid.');
  });

  it('refuses missing, garbage and expired tokens', async () => {
    const { d } = deps();
    const { decline } = signBookingTokenPair(claims, SECRET, NOW, 60);
    expect((await handleDeclineGet(dget(null), d)).status).toBe(400);
    expect((await handleDeclineGet(dget('a.b'), d)).status).toBe(400);
    const late = { ...d, now: () => new Date(NOW.getTime() + 2 * 3_600_000) };
    expect((await handleDeclineGet(dget(decline.token), late)).status).toBe(410);
  });

  it('a confirm after viewing the decline page still needs a confirm token', async () => {
    const { d, createEvent } = deps();
    const { confirm, decline } = signBookingTokenPair(claims, SECRET, NOW, 60);
    await handleDeclineGet(dget(decline.token), d);
    expect((await handleConfirmPost(post(decline.token), d)).status).toBe(400);
    expect((await handleConfirmPost(post(confirm.token), d)).status).toBe(200);
    expect(createEvent).toHaveBeenCalledTimes(1);
  });
});
