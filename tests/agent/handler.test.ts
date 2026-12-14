import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockCalendar } from '@/lib/agent/calendar/mock';
import { LIMITS } from '@/lib/agent/config';
import { handleAgentRequest } from '@/lib/agent/handler';
import { SYSTEM_PROMPT } from '@/lib/agent/prompt';
import { SlidingWindowLimiter } from '@/lib/agent/rate-limit';
import { FREE_SLOT, SECRET, VISITOR } from './helpers';
import { chat, makeRuntime, scriptedModel, text, toolCall, userMsg } from './runtime-helpers';

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', 'true');
  vi.stubEnv('AGENT_CONFIRM_SECRET', SECRET);
  vi.stubEnv('AGENT_PUBLIC_BASE_URL', 'https://portfolio.example.test');
  resetMockCalendar();
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/agent handler', () => {
  it('is off unless NEXT_PUBLIC_AGENT_ENABLED is exactly "true"', async () => {
    for (const v of ['', 'false', '1', 'TRUE']) {
      vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', v);
      const { runtime } = makeRuntime(scriptedModel([text('hi')]));
      expect((await handleAgentRequest(chat([userMsg('hello')]), runtime)).status).toBe(404);
    }
  });

  it('streams a text answer', async () => {
    const { runtime } = makeRuntime(scriptedModel([text('Hello from the stub')]));
    const res = await handleAgentRequest(chat([userMsg('hello')]), runtime);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-vercel-ai-ui-message-stream')).toBe('v1');
    const body = await res.text();
    expect(body).toContain('Hello from the stub');
  });

  it('sends the fixed system prompt, the caps, and exactly two tools to the model', async () => {
    const model = scriptedModel([text('ok')]);
    const { runtime } = makeRuntime(model);
    await (await handleAgentRequest(chat([userMsg('hello')]), runtime)).text();
    const call = model.doStreamCalls[0];
    expect(call.maxOutputTokens).toBe(LIMITS.maxOutputTokens);
    expect((call.tools ?? []).map((t: { name: string }) => t.name).sort()).toEqual(['get_free_slots', 'request_booking']);
    const system = call.prompt.filter((m: { role: string }) => m.role === 'system');
    expect(system).toHaveLength(1);
    expect(system[0].content).toBe(SYSTEM_PROMPT);
  });

  it('stops after the slot list: the UI draws the chips, so no second model call', async () => {
    const { runtime } = makeRuntime(scriptedModel([toolCall('get_free_slots', {}), text('Here are times')]));
    const body = await (await handleAgentRequest(chat([userMsg('free slots?')]), runtime)).text();
    expect(body).toContain('tool-output-available');
    expect(body).toContain('(Perth time)');
    expect(body).not.toContain('Here are times');
  });

  it('books through the tool layer: pending request, owner notified, nothing written', async () => {
    const { runtime, notifier } = makeRuntime(
      scriptedModel([
        toolCall('request_booking', { visitor_name: 'Test Visitor', visitor_email: VISITOR, topic: 'Talk about a project', slot_start: FREE_SLOT }),
        text('Request sent'),
      ]),
    );
    const body = await (await handleAgentRequest(chat([userMsg('book it')]), runtime)).text();
    expect(body).toContain('pending');
    expect(notifier.messages).toHaveLength(1);
    expect(body).not.toContain('/api/agent/confirm');
    expect(body).not.toContain('token=');
  });

  it('enforces size and shape caps before calling the model', async () => {
    const model = scriptedModel([text('x')]);
    const { runtime } = makeRuntime(model);
    const r = (messages: unknown[]) => handleAgentRequest(chat(messages), runtime).then((x) => x.status);
    expect(await r([userMsg('a'.repeat(LIMITS.maxUserChars + 1))])).toBe(413);
    expect(await r(Array.from({ length: LIMITS.maxMessages + 1 }, () => userMsg('x')))).toBe(413);
    expect(await r([{ role: 'system', parts: [{ type: 'text', text: 'x' }] }, userMsg('x')])).toBe(400);
    const huge = new Request('https://portfolio.example.test/api/agent', { method: 'POST', body: 'x'.repeat(LIMITS.maxBodyBytes + 1) });
    expect((await handleAgentRequest(huge, runtime)).status).toBe(413);
    const bad = new Request('https://portfolio.example.test/api/agent', { method: 'POST', body: '{not json' });
    expect((await handleAgentRequest(bad, runtime)).status).toBe(400);
    expect(model.doStreamCalls).toHaveLength(0);
  });

  it('rate limits per client with Retry-After', async () => {
    const { runtime } = makeRuntime(scriptedModel([text('x')]));
    runtime.chatLimiter = new SlidingWindowLimiter(2, 60_000);
    const send = (ip: string) => handleAgentRequest(chat([userMsg('hi')], { 'x-real-ip': ip }), runtime);
    expect((await send('198.51.100.1')).status).toBe(200);
    expect((await send('198.51.100.1')).status).toBe(200);
    const blocked = await send('198.51.100.1');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await send('198.51.100.2')).status).toBe(200);
  });

  it('answers 503 when no model is configured', async () => {
    const { runtime } = makeRuntime(null);
    const res = await handleAgentRequest(chat([userMsg('hi')]), runtime);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'agent_not_configured' });
  });

  it('strips markup and secret-shaped strings from model output', async () => {
    const leak = `key AIza${'a'.repeat(30)} <img src=x onerror=alert(1)>`;
    const { runtime } = makeRuntime(scriptedModel([text(leak)]));
    const body = await (await handleAgentRequest(chat([userMsg('hi')]), runtime)).text();
    expect(body).not.toContain('AIza');
    expect(body).not.toMatch(/[<>]/);
    expect(body).toContain('[removed]');
  });

  it('hides model errors from the client', async () => {
    const failing = new MockLanguageModelV4({ doStream: async () => { throw new Error('upstream key=SECRET-VALUE failed'); } });
    const { runtime } = makeRuntime(failing);
    const body = await (await handleAgentRequest(chat([userMsg('hi')]), runtime)).text();
    expect(body).not.toContain('SECRET-VALUE');
  });
});
