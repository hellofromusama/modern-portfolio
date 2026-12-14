import { describe, expect, it } from 'vitest';
import { MAX_STRING, hashedSessionId, redact, redactAttributes, redactString } from '@/lib/agent/telemetry-redact';
import { FREE_SLOT, NOW, VISITOR, mail } from './helpers';

// Fake, non-functional token shapes. Never a real token.
const FAKE_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.ZmFrZS1zaWduYXR1cmUtdmFsdWU';
const FAKE_SIGNED = 'cGF5bG9hZC1wYXlsb2FkLXBheWxvYWQ.c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWc';

describe('redactString', () => {
  it('replaces every email address', () => {
    expect(redactString(`write to ${VISITOR} or ${mail('other', 'example.com')}`)).toBe('write to [email] or [email]');
  });

  it('removes JWT-like and signed xxx.yyy tokens, and token query values', () => {
    const out = redactString(`a ${FAKE_JWT} b ${FAKE_SIGNED} c https://x.test/api/agent/confirm?token=abc123def`);
    expect(out).not.toContain('eyJ');
    expect(out).not.toContain(FAKE_SIGNED);
    expect(out).not.toContain('abc123def');
    expect(out).toContain('token=[token]');
  });

  it('removes IPv4 and IPv6 addresses but keeps ISO times', () => {
    const out = redactString(`from 203.0.113.9 and 2001:db8:0:0:0:0:0:1 and fe80::1 at ${FREE_SLOT}`);
    expect(out).not.toMatch(/203\.0\.113\.9|2001:db8|fe80::1/);
    expect(out).toContain(FREE_SLOT);
  });

  it('truncates huge strings, and still scrubs before the cut', () => {
    const huge = `${VISITOR} ${'x'.repeat(MAX_STRING * 5)}`;
    const out = redactString(huge);
    expect(out.length).toBeLessThanOrEqual(MAX_STRING + 20);
    expect(out.endsWith('...[truncated]')).toBe(true);
    expect(out).not.toContain(VISITOR);
  });
});

describe('redact', () => {
  it('drops visitor name, email and topic from booking input, keeps the slot', () => {
    const input = { visitor_name: 'Test Visitor', visitor_email: VISITOR, topic: 'Secret project plan', slot_start: FREE_SLOT };
    expect(redact(input)).toEqual({ slot_start: FREE_SLOT });
  });

  it('drops unknown keys (allow-list, not deny-list)', () => {
    expect(redact({ status: 'pending', ip: '203.0.113.9', token: FAKE_SIGNED, whatever: 'x', confirmUrl: 'https://x.test' })).toEqual({
      status: 'pending',
    });
  });

  it('keeps status codes, tool names and numbers', () => {
    expect(redact({ status: 'rejected', code: 'slot_unavailable' })).toEqual({ status: 'rejected', code: 'slot_unavailable' });
    expect(redact({ status: 'error', code: 'notify_failed' })).toEqual({ status: 'error', code: 'notify_failed' });
    expect(redact({ type: 'tool_call', name: 'request_booking', id: 'c1' })).toEqual({ type: 'tool_call', name: 'request_booking', id: 'c1' });
  });

  it('keeps `name` only when it is a known tool name', () => {
    expect(redact({ name: 'Test Visitor' })).toEqual({});
    expect(redact({ name: 'get_free_slots' })).toEqual({ name: 'get_free_slots' });
  });

  it('walks nested objects and arrays', () => {
    const msgs = [
      {
        role: 'assistant',
        parts: [
          { type: 'text', content: `email me at ${VISITOR}` },
          {
            type: 'tool_call',
            name: 'request_booking',
            arguments: { visitor_name: 'Test Visitor', topic: 'Secret project plan', slot_start: FREE_SLOT, nested: { deep: VISITOR } },
          },
        ],
      },
    ];
    const out = JSON.stringify(redact(msgs));
    expect(out).not.toContain(VISITOR);
    expect(out).not.toContain('Test Visitor');
    expect(out).not.toContain('Secret project plan');
    expect(out).toContain('[text ');
    expect(out).toContain('request_booking');
    expect(out).toContain(FREE_SLOT);
  });

  it('replaces message text with its length, so names typed in chat never leave', () => {
    expect(redact({ type: 'text', content: 'I am Test Visitor' })).toEqual({ type: 'text', content: '[text 17 chars]' });
    expect(redact({ role: 'user', content: [{ type: 'text', content: 'hi' }] })).toEqual({
      role: 'user',
      content: [{ type: 'text', content: '[text 2 chars]' }],
    });
  });

  it('parses JSON text, redacts it by key and encodes it again', () => {
    const json = JSON.stringify({ visitor_name: 'Test Visitor', visitor_email: VISITOR, slot_start: FREE_SLOT });
    expect(redact(json)).toBe(JSON.stringify({ slot_start: FREE_SLOT }));
  });

  it('handles non-string values', () => {
    expect(redact(42)).toBe(42);
    expect(redact(true)).toBe(true);
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeUndefined();
    expect(redact(Number.NaN)).toBeNull();
    expect(redact(BigInt(1))).toBeUndefined();
    expect(redact(() => 1)).toBeUndefined();
    expect(redact(Symbol('s'))).toBeUndefined();
    expect(redact({ status: 'ok', slot_minutes: 30, within_days: undefined })).toEqual({ status: 'ok', slot_minutes: 30 });
    expect(redact([1, undefined, 'a'])).toEqual([1, 'a']);
  });

  it('bounds depth and array length', () => {
    let deep: Record<string, unknown> = { content: 'leaf' };
    for (let i = 0; i < 50; i++) deep = { parts: deep };
    expect(JSON.stringify(redact(deep))).toContain('[depth]');
    expect((redact(Array.from({ length: 1000 }, (_, i) => i)) as unknown[]).length).toBe(200);
  });

  it('is pure: the input is not changed', () => {
    const input = { visitor_name: 'Test Visitor', slot_start: FREE_SLOT };
    redact(input);
    expect(input).toEqual({ visitor_name: 'Test Visitor', slot_start: FREE_SLOT });
  });
});

describe('redactAttributes', () => {
  it('keeps model id, usage, latency and tool names; drops unknown attributes', () => {
    const out = redactAttributes({
      'gen_ai.request.model': 'mock-model-id',
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.client.operation.duration': 0.4,
      'gen_ai.tool.name': 'request_booking',
      'gen_ai.execute_tool.duration': 0.01,
      'client.address': '203.0.113.9',
      'user.email': VISITOR,
      'langfuse.observation.metadata.x': 'y',
    });
    expect(out).toEqual({
      'gen_ai.request.model': 'mock-model-id',
      'gen_ai.usage.input_tokens': 12,
      'gen_ai.client.operation.duration': 0.4,
      'gen_ai.tool.name': 'request_booking',
      'gen_ai.execute_tool.duration': 0.01,
    });
  });

  it('drops the static system prompt and any attribute not listed', () => {
    expect(redactAttributes({ 'gen_ai.system_instructions': '[{"type":"text","content":"x"}]', 'gen_ai.tool.definitions': '[]' })).toEqual({});
  });

  it('redacts content attributes by key', () => {
    const out = redactAttributes({
      'gen_ai.tool.call.arguments': JSON.stringify({ visitor_name: 'Test Visitor', visitor_email: VISITOR, topic: 'Secret', slot_start: FREE_SLOT }),
      'gen_ai.tool.call.result': JSON.stringify({ status: 'pending', slot: { start: FREE_SLOT, label: 'Tue 9:00 am' } }),
    });
    expect(out['gen_ai.tool.call.arguments']).toBe(JSON.stringify({ slot_start: FREE_SLOT }));
    expect(out['gen_ai.tool.call.result']).toContain('pending');
  });
});

describe('hashedSessionId', () => {
  it('is 16 hex chars, stable within a day, different across days and IPs, never the IP', () => {
    const a = hashedSessionId('203.0.113.9', 'salt-value', NOW);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(hashedSessionId('203.0.113.9', 'salt-value', new Date(NOW.getTime() + 3_600_000))).toBe(a);
    expect(hashedSessionId('203.0.113.9', 'salt-value', new Date(NOW.getTime() + 86_400_000))).not.toBe(a);
    expect(hashedSessionId('203.0.113.10', 'salt-value', NOW)).not.toBe(a);
    expect(a).not.toContain('203');
  });

  it('returns undefined without a salt', () => {
    expect(hashedSessionId('203.0.113.9', undefined, NOW)).toBeUndefined();
    expect(hashedSessionId('203.0.113.9', '', NOW)).toBeUndefined();
  });
});
