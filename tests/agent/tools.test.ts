import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { TOOL_NAMES, createAgentTools } from '@/lib/agent/tools';
import { verifyBookingToken } from '@/lib/agent/tokens';
import { FREE_SLOT, NOW, SECRET, VISITOR, execute, spyCalendar, toolDeps } from './helpers';

const booking = { visitor_name: 'Test Visitor', visitor_email: VISITOR, topic: 'Talk about a project', slot_start: FREE_SLOT };

describe('tool set', () => {
  it('has exactly two tools', () => {
    const { deps } = toolDeps();
    expect(Object.keys(createAgentTools(deps)).sort()).toEqual([...TOOL_NAMES].sort());
    expect(TOOL_NAMES).toEqual(['get_free_slots', 'request_booking']);
  });

  it('chat-path source never references a calendar writer', () => {
    for (const f of ['tools.ts', 'handler.ts', 'runtime.ts']) {
      const src = readFileSync(new URL(`../../src/lib/agent/${f}`, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/getEventWriter|calendar\/writer|createEvent|EventWriter/);
    }
    const route = readFileSync(new URL('../../src/app/api/agent/route.ts', import.meta.url), 'utf8');
    expect(route).not.toMatch(/writer|createEvent/);
  });
});

describe('get_free_slots', () => {
  it('returns only start and label per slot, in Perth time', async () => {
    const { deps } = toolDeps();
    const r = await execute<{ status: string; timezone: string; slots: Array<Record<string, string>> }>(
      createAgentTools(deps).get_free_slots,
      {},
    );
    expect(r.status).toBe('ok');
    expect(r.timezone).toBe('Australia/Perth');
    expect(r.slots.length).toBeGreaterThan(5);
    for (const s of r.slots) expect(Object.keys(s).sort()).toEqual(['label', 'start']);
  });

  it('never reveals event titles, attendees or any calendar detail', async () => {
    const { reader } = spyCalendar([
      {
        start: '2026-12-15T02:00:00.000Z',
        end: '2026-12-15T03:00:00.000Z',
        summary: 'SECRET-TITLE',
        description: 'SECRET-DESC',
        location: 'SECRET-PLACE',
        attendees: [{ email: 'secret-attendee' }],
        organizer: 'secret-organizer',
        id: 'secret-event-id',
      },
    ]);
    const { deps } = toolDeps({ calendar: reader });
    const r = await execute(createAgentTools(deps).get_free_slots, {});
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/secret/i);
    expect(Object.keys(r as object).sort()).toEqual(['slot_minutes', 'slots', 'status', 'timezone']);
  });

  it('hides busy time: the busy block is simply absent', async () => {
    const { reader } = spyCalendar([{ start: '2026-12-15T02:00:00.000Z', end: '2026-12-15T03:00:00.000Z' }]);
    const { deps } = toolDeps({ calendar: reader });
    const r = await execute<{ slots: Array<{ start: string }> }>(createAgentTools(deps).get_free_slots, { within_days: 2 });
    expect(r.slots.map((s) => s.start)).not.toContain('2026-12-15T02:00:00.000Z');
  });

  it('fails closed and without detail when the calendar errors', async () => {
    const { deps } = toolDeps({
      calendar: { kind: 'google', getBusy: async () => { throw new Error('token abc123 rejected'); } },
    });
    const r = await execute(createAgentTools(deps).get_free_slots, {});
    expect(r).toEqual({ status: 'error', code: 'calendar_unavailable' });
  });
});

describe('request_booking', () => {
  it('creates a pending request, notifies the owner once, and never writes to the calendar', async () => {
    const { reader, createEvent } = spyCalendar();
    const { deps, notifier } = toolDeps({ calendar: reader });
    const r = await execute<{ status: string }>(createAgentTools(deps).request_booking, booking);
    expect(r.status).toBe('pending');
    expect(createEvent).not.toHaveBeenCalled();
    expect(notifier.messages).toHaveLength(1);
  });

  it('puts a verifiable confirm link in the owner message only, never in the tool result', async () => {
    const { deps, notifier } = toolDeps();
    const r = await execute(createAgentTools(deps).request_booking, booking);
    const result = JSON.stringify(r);
    expect(result).not.toMatch(/token|confirm\?|api\/agent|https?:/i);

    const url = notifier.messages[0].text.match(/https:\/\/\S+/)?.[0] ?? '';
    expect(url.startsWith('https://portfolio.example.test/api/agent/confirm?token=')).toBe(true);
    const token = new URL(url).searchParams.get('token');
    const v = verifyBookingToken(token, SECRET, NOW);
    expect(v.ok && v.claims.start).toBe(FREE_SLOT);
    expect(v.ok && v.claims.email).toBe(VISITOR);
  });

  it('owner message has Confirm and Decline links that are not interchangeable', async () => {
    const { deps, notifier } = toolDeps();
    await execute(createAgentTools(deps).request_booking, booking);
    const m = notifier.messages[0];
    const urls = m.text.match(/https:\/\/\S+/g) ?? [];
    const confirmUrl = urls.find((u) => u.includes('/api/agent/confirm?token='))!;
    const declineUrl = urls.find((u) => u.includes('/api/agent/decline?token='))!;
    expect(confirmUrl && declineUrl).toBeTruthy();
    const ct = new URL(confirmUrl).searchParams.get('token');
    const dt = new URL(declineUrl).searchParams.get('token');
    expect(verifyBookingToken(ct, SECRET, NOW, 'confirm').ok).toBe(true);
    expect(verifyBookingToken(dt, SECRET, NOW, 'decline').ok).toBe(true);
    expect(verifyBookingToken(dt, SECRET, NOW, 'confirm').ok).toBe(false);
    expect(verifyBookingToken(ct, SECRET, NOW, 'decline').ok).toBe(false);
    // HTML card has both buttons with the same links.
    expect(m.html).toContain('>Confirm</a>');
    expect(m.html).toContain('>Decline</a>');
    expect(m.html).toContain(`href="${confirmUrl}"`);
    expect(m.html).toContain(`href="${declineUrl}"`);
    // Visitor text never reaches the subject.
    expect(m.subject).not.toContain(VISITOR);
  });

  it('escapes visitor text in the HTML body', async () => {
    const { deps, notifier } = toolDeps();
    await execute(createAgentTools(deps).request_booking, {
      ...booking,
      visitor_name: "O'Brien & Sons",
    });
    expect(notifier.messages[0].html).toContain('O&#39;Brien &amp; Sons');
    expect(notifier.messages[0].html).not.toContain("O'Brien &");
  });

  it('rejects a slot that is not free, off the grid, outside hours, in the past or too far out', async () => {
    const { deps, notifier } = toolDeps();
    const t = createAgentTools(deps).request_booking;
    for (const slot of [
      '2026-12-15T02:00:00.000Z', // 10:00 Perth, busy in the mock calendar
      '2026-12-15T01:15:00.000Z', // off the 30 minute grid
      '2026-12-14T19:00:00.000Z', // 03:00 Perth
      '2026-12-13T01:00:00.000Z', // past
      '2026-12-20T01:00:00.000Z', // Sunday
      '2027-01-20T01:00:00.000Z', // beyond 14 days
    ]) {
      const r = await execute<{ code: string }>(t, { ...booking, slot_start: slot });
      expect(r.code, slot).toBe('slot_unavailable');
    }
    expect(notifier.messages).toHaveLength(0);
  });

  it('accepts the label or a local time for a free slot (history has no tool results)', async () => {
    for (const s of ['Tue 15 Dec, 09:00 (Perth time)', 'Tue 15 Dec, 09:00', '2026-12-15T09:00']) {
      const { deps, notifier } = toolDeps();
      const r = await execute<{ status: string }>(createAgentTools(deps).request_booking, { ...booking, slot_start: s });
      expect(r.status, s).toBe('pending');
      expect(notifier.messages, s).toHaveLength(1);
    }
  });

  it('still refuses busy or made-up slots given as labels, local times or words', async () => {
    const { deps, notifier } = toolDeps();
    const t = createAgentTools(deps).request_booking;
    for (const s of ['Tue 15 Dec, 10:00 (Perth time)', '2026-12-15T10:00', 'tomorrow', 'Tue 15 Dec']) {
      const r = await execute<{ code: string }>(t, { ...booking, slot_start: s });
      expect(r.code, s).toBe('slot_unavailable');
    }
    expect(notifier.messages).toHaveLength(0);
  });

  it('rejects invalid input with field names only', async () => {
    const { deps, notifier } = toolDeps();
    const r = await execute<{ status: string; fields: string[] }>(createAgentTools(deps).request_booking, {
      ...booking,
      visitor_email: 'nope',
    });
    expect(r).toEqual({ status: 'rejected', code: 'invalid_input', fields: ['visitor_email'] });
    expect(notifier.messages).toHaveLength(0);
  });

  it('rate limits bookings per client and globally', async () => {
    const { deps, notifier } = toolDeps();
    const t = createAgentTools(deps).request_booking;
    const slots = ['2026-12-15T01:00:00.000Z', '2026-12-15T01:30:00.000Z', '2026-12-15T04:00:00.000Z', '2026-12-15T04:30:00.000Z'];
    const codes: string[] = [];
    for (const s of slots) {
      const r = await execute<{ status: string; code?: string }>(t, { ...booking, slot_start: s });
      codes.push(r.status === 'pending' ? 'pending' : r.code!);
    }
    expect(codes).toEqual(['pending', 'pending', 'pending', 'rate_limited']);
    expect(notifier.messages).toHaveLength(3);
  });

  it('does not notify when the server is not configured', async () => {
    const { deps, notifier } = toolDeps({ secret: undefined });
    expect(await execute(createAgentTools(deps).request_booking, booking)).toEqual({ status: 'error', code: 'not_configured' });
    const second = toolDeps({ baseUrl: undefined });
    expect(await execute(createAgentTools(second.deps).request_booking, booking)).toEqual({ status: 'error', code: 'not_configured' });
    expect(notifier.messages).toHaveLength(0);
  });

  it('reports a notifier failure without detail', async () => {
    const { deps } = toolDeps({ getNotifier: () => { throw new Error('smtp password wrong'); } });
    const r = await execute(createAgentTools(deps).request_booking, booking);
    expect(r).toEqual({ status: 'error', code: 'notify_failed' });
  });

  it('logs without personal data', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { deps } = toolDeps();
    await execute(createAgentTools(deps).request_booking, booking);
    const logged = log.mock.calls.flat().join('\n');
    log.mockRestore();
    expect(logged).toContain('booking_requested');
    expect(logged).not.toContain(VISITOR);
    expect(logged).not.toContain('Test Visitor');
    expect(logged).not.toContain('Talk about a project');
  });
});
