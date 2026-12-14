import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace-base';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { resetMockCalendar } from '@/lib/agent/calendar/mock';
import { handleAgentRequest } from '@/lib/agent/handler';
import { flushTelemetry } from '@/lib/agent/telemetry';
import { setupAgentTelemetry } from '@/lib/agent/telemetry-setup';
import { FREE_SLOT, SECRET, VISITOR } from './helpers';
import { chat, makeRuntime, scriptedModel, text, toolCall, userMsg } from './runtime-helpers';

// One chat turn with the flag on, exported to an in-memory stub instead of
// Langfuse. The whole exported payload is scanned for personal data.

const NAME = 'Test Visitor';
const TOPIC = 'Talk about a confidential project';
// A fake token shape, never a real one.
const FAKE_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.ZmFrZS1zaWduYXR1cmUtdmFsdWU';
const IP = '203.0.113.9';

const exporter = new InMemorySpanExporter();
let spans: ReadableSpan[] = [];
let body = '';
let notified = '';

beforeAll(async () => {
  vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', 'true');
  vi.stubEnv('AGENT_CONFIRM_SECRET', SECRET);
  vi.stubEnv('AGENT_PUBLIC_BASE_URL', 'https://portfolio.example.test');
  vi.stubEnv('LANGFUSE_ENABLED', 'true');
  // Placeholders: the stub exporter never sends anything anywhere.
  vi.stubEnv('LANGFUSE_PUBLIC_KEY', 'placeholder-public');
  vi.stubEnv('LANGFUSE_SECRET_KEY', 'placeholder-secret');
  resetMockCalendar();
  setupAgentTelemetry({ exporter });

  const { runtime, notifier } = makeRuntime(
    scriptedModel([
      toolCall('request_booking', { visitor_name: NAME, visitor_email: VISITOR, topic: TOPIC, slot_start: FREE_SLOT }),
      text(`Request sent for ${NAME}. I will email ${VISITOR}.`),
    ]),
  );
  const res = await handleAgentRequest(
    chat([userMsg(`Please book it. My email is ${VISITOR}, ref ${FAKE_TOKEN}`)], { 'x-real-ip': IP }),
    runtime,
  );
  body = await res.text();
  notified = JSON.stringify(notifier.messages);
  await flushTelemetry();
  spans = exporter.getFinishedSpans();
});
afterAll(() => vi.unstubAllEnvs());

function serialize(all: ReadableSpan[]): string {
  return JSON.stringify(
    all.map((s) => ({
      name: s.name,
      traceId: s.spanContext().traceId,
      attributes: s.attributes,
      events: s.events,
      status: s.status,
      links: s.links,
      resource: s.resource.attributes,
      scope: s.instrumentationScope,
    })),
  );
}

describe('Langfuse tracing with a stub exporter', () => {
  it('the turn itself worked and the owner got the real details', () => {
    expect(body).toContain('pending');
    // Sanity check that the fixture data really flowed through the tools.
    expect(notified).toContain(NAME);
  });

  it('exports exactly one trace for one turn', () => {
    expect(spans.length).toBeGreaterThan(0);
    expect(new Set(spans.map((s) => s.spanContext().traceId)).size).toBe(1);
    const roots = spans.filter((s) => !s.parentSpanContext);
    expect(roots).toHaveLength(1);
  });

  it('has no email, name, topic, token or IP anywhere in the exported payload', () => {
    const payload = serialize(spans);
    expect(payload).not.toContain(VISITOR);
    expect(payload).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(payload).not.toContain(NAME);
    expect(payload).not.toContain('Visitor');
    expect(payload).not.toContain(TOPIC);
    expect(payload).not.toContain('confidential');
    expect(payload).not.toContain('eyJ');
    expect(payload).not.toContain('token=');
    expect(payload).not.toContain(IP);
    expect(payload).not.toContain(SECRET);
  });

  it('keeps tool names, status codes, token counts, latency, model id and a hashed session id', () => {
    const payload = serialize(spans);
    expect(payload).toContain('request_booking');
    expect(payload).toContain('pending');
    expect(payload).toContain('gen_ai.usage.input_tokens');
    expect(payload).toContain('gen_ai.execute_tool.duration');
    expect(payload).toContain('mock-model-id');
    expect(payload).toContain('[text ');
    const sessions = spans.map((s) => s.attributes['langfuse.session.id']).filter(Boolean);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatch(/^[0-9a-f]{16}$/);
  });
});
