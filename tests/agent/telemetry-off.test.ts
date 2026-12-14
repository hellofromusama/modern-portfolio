import { trace } from '@opentelemetry/api';
import { registerTelemetry, type Telemetry } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetMockCalendar } from '@/lib/agent/calendar/mock';
import { handleAgentRequest } from '@/lib/agent/handler';
import { agentTelemetryOptions, isLangfuseEnabled } from '@/lib/agent/telemetry';
import { register } from '@/instrumentation';
import { FREE_SLOT, NOW, SECRET, VISITOR } from './helpers';
import { chat, makeRuntime, scriptedModel, text, toolCall, userMsg } from './runtime-helpers';

const setupSpy = vi.fn();
vi.mock('@/lib/agent/telemetry-setup', () => ({ setupAgentTelemetry: setupSpy }));

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', 'true');
  vi.stubEnv('AGENT_CONFIRM_SECRET', SECRET);
  vi.stubEnv('AGENT_PUBLIC_BASE_URL', 'https://portfolio.example.test');
  vi.stubEnv('NEXT_RUNTIME', 'nodejs');
  vi.stubEnv('LANGFUSE_ENABLED', '');
  resetMockCalendar();
  setupSpy.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe('Langfuse flag off', () => {
  it('is on only for exactly "true" with both keys present', () => {
    const keys = { LANGFUSE_PUBLIC_KEY: 'placeholder', LANGFUSE_SECRET_KEY: 'placeholder' };
    const env = (v: Record<string, string>) => v as unknown as NodeJS.ProcessEnv;
    expect(isLangfuseEnabled(env({ ...keys, LANGFUSE_ENABLED: 'true' }))).toBe(true);
    for (const v of ['', 'false', '1', 'TRUE', 'yes']) expect(isLangfuseEnabled(env({ ...keys, LANGFUSE_ENABLED: v }))).toBe(false);
    expect(isLangfuseEnabled(env({ LANGFUSE_ENABLED: 'true', LANGFUSE_PUBLIC_KEY: 'placeholder' }))).toBe(false);
    expect(isLangfuseEnabled(env({ LANGFUSE_ENABLED: 'true', LANGFUSE_SECRET_KEY: 'placeholder' }))).toBe(false);
  });

  it('instrumentation registers no processor and no tracer provider', async () => {
    await register();
    expect(setupSpy).not.toHaveBeenCalled();
    // The global provider is still the no-op proxy with no delegate.
    const provider = trace.getTracerProvider() as unknown as { getDelegate: () => object };
    expect(provider.constructor.name).toBe('ProxyTracerProvider');
    expect(provider.getDelegate().constructor.name).toBe('NoopTracerProvider');
  });

  it('instrumentation does register when the flag and keys are set', async () => {
    vi.stubEnv('LANGFUSE_ENABLED', 'true');
    vi.stubEnv('LANGFUSE_PUBLIC_KEY', 'placeholder');
    vi.stubEnv('LANGFUSE_SECRET_KEY', 'placeholder');
    await register();
    expect(setupSpy).toHaveBeenCalledTimes(1);
  });

  it('handler opts the call out of telemetry, so a registered integration sees nothing', async () => {
    expect(agentTelemetryOptions('203.0.113.9', NOW)).toEqual({ telemetry: { isEnabled: false } });

    const events: string[] = [];
    const recorder: Telemetry = {
      onStart: () => void events.push('start'),
      onLanguageModelCallStart: () => void events.push('model'),
      onToolExecutionStart: () => void events.push('tool'),
      onStepEnd: () => void events.push('step'),
    };
    registerTelemetry(recorder);

    const { runtime } = makeRuntime(
      scriptedModel([
        toolCall('request_booking', { visitor_name: 'Test Visitor', visitor_email: VISITOR, topic: 'Talk about a project', slot_start: FREE_SLOT }),
        text('Request sent'),
      ]),
    );
    const body = await (await handleAgentRequest(chat([userMsg('book it')]), runtime)).text();
    expect(body).toContain('pending');
    expect(events).toEqual([]);

    // Control: the same recorder does see a turn once the flag is on, so the
    // empty result above is not a broken recorder.
    vi.stubEnv('LANGFUSE_ENABLED', 'true');
    vi.stubEnv('LANGFUSE_PUBLIC_KEY', 'placeholder');
    vi.stubEnv('LANGFUSE_SECRET_KEY', 'placeholder');
    const on = makeRuntime(scriptedModel([text('hello')]));
    await (await handleAgentRequest(chat([userMsg('hi')]), on.runtime)).text();
    expect(events).toContain('start');
    expect(events).toContain('model');
  });
});
