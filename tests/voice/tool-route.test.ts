import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockCalendar } from '@/lib/agent/calendar/mock';
import { handleVoiceToken, handleVoiceTool } from '@/lib/agent/voice/handler';
import { createVoiceSession } from '@/lib/agent/voice/session';
import { createAgentTools } from '@/lib/agent/tools';
import { FREE_SLOT, NOW, SECRET, VISITOR, execute, toolDeps } from '../agent/helpers';
import { makeVoiceRuntime, post, voiceEnv } from './helpers';

beforeEach(() => {
  voiceEnv();
  resetMockCalendar();
});
afterEach(() => vi.unstubAllEnvs());

const booking = { visitor_name: 'Test Visitor', visitor_email: VISITOR, topic: 'Talk about a project', slot_start: FREE_SLOT };

async function startCall() {
  const voice = makeVoiceRuntime();
  const { session } = await (await handleVoiceToken(post('token'), voice.runtime)).json();
  const call = (body: object) => handleVoiceTool(post('tool', { session, ...body }), voice.runtime);
  return { ...voice, session: session as string, call };
}

describe('POST /api/agent/voice/tool', () => {
  it('lists the same slots as the text tool', async () => {
    const { call } = await startCall();
    const { result } = await (await call({ name: 'get_free_slots', args: {} })).json();
    expect(result).toEqual(await execute(createAgentTools(toolDeps().deps).get_free_slots, {}));
    expect(result.slots.length).toBeGreaterThan(0);
  });

  it('creates a pending booking exactly like the text path', async () => {
    const { call, notifier } = await startCall();
    const res = await call({ name: 'request_booking', args: booking });
    const text = await res.text();
    const viaText = toolDeps();
    const expected = await execute(createAgentTools(viaText.deps).request_booking, booking);
    expect(JSON.parse(text).result).toEqual(expected);
    expect(JSON.parse(text).result.status).toBe('pending');
    expect(notifier.messages).toHaveLength(1);
    expect(notifier.messages[0].subject).toBe(viaText.notifier.messages[0].subject);
    expect(text).not.toMatch(/token=|\/api\/agent\/confirm/);
  });

  it('rejects bad input with the text agent schemas and notifies nobody', async () => {
    const { call, notifier } = await startCall();
    const bad = { ...booking, visitor_name: 'A <b>', visitor_email: 'not-an-email', topic: 'x' };
    const { result } = await (await call({ name: 'request_booking', args: bad })).json();
    expect(result).toEqual({ status: 'rejected', code: 'invalid_input', fields: ['visitor_name', 'visitor_email', 'topic'] });
    expect((await (await call({ name: 'request_booking' })).json()).result.code).toBe('invalid_input');
    expect((await (await call({ name: 'get_free_slots', args: { within_days: 999 } })).json()).result.code).toBe('invalid_input');
    expect(notifier.messages).toHaveLength(0);
  });

  it('runs no tool but the two', async () => {
    const { call } = await startCall();
    for (const name of ['resume_link', 'send_email', 'toString', '__proto__', 'constructor', '']) {
      expect((await call({ name, args: {} })).status).toBe(400);
    }
  });

  it('rejects unknown, forged and finished sessions', async () => {
    const { runtime, session, call, clock, notifier } = await startCall();
    const other = createVoiceSession('y'.repeat(48), NOW.getTime() + 60_000);
    const longer = session.replace(/\.(\d+)\./, (_, t) => `.${Number(t) + 1e9}.`);
    for (const s of ['', 'nope', other, longer, createVoiceSession(SECRET, NOW.getTime())]) {
      const res = await handleVoiceTool(post('tool', { session: s, name: 'request_booking', args: booking }), runtime);
      expect(res.status).toBe(401);
    }
    clock.now += 209_000;
    expect((await call({ name: 'get_free_slots' })).status).toBe(200);
    clock.now += 1_000;
    expect((await call({ name: 'request_booking', args: booking })).status).toBe(401);
    expect(notifier.messages).toHaveLength(0);
  });

  it('shares the booking limit with the text chat', async () => {
    const { runtime, call, notifier } = await startCall();
    for (let i = 0; i < 3; i++) runtime.agent.bookingPerIpLimiter.check('203.0.113.9');
    expect((await (await call({ name: 'request_booking', args: booking })).json()).result).toEqual({ status: 'rejected', code: 'rate_limited' });
    expect(notifier.messages).toHaveLength(0);
  });

  it('limits tool calls per call and checks the body', async () => {
    const { runtime, call } = await startCall();
    for (let i = 0; i < 12; i++) expect((await call({ name: 'get_free_slots' })).status).toBe(200);
    expect((await call({ name: 'get_free_slots' })).status).toBe(429);
    expect((await handleVoiceTool(post('tool', '{bad'), runtime)).status).toBe(400);
    expect((await handleVoiceTool(post('tool', 'x'.repeat(9000)), runtime)).status).toBe(413);
  });

  it('logs no visitor data', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { call } = await startCall();
    await call({ name: 'request_booking', args: booking });
    const written = log.mock.calls.flat().join('\n');
    log.mockRestore();
    expect(written).toContain('booking_requested');
    for (const secret of [VISITOR, 'Test Visitor', 'Talk about', '203.0.113.9']) expect(written).not.toContain(secret);
  });
});
