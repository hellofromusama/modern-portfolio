import { OpenTelemetry } from '@ai-sdk/otel';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import type { Context } from '@opentelemetry/api';
import type { ReadableSpan, Span, SpanExporter, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { registerTelemetry } from 'ai';
import { AGENT_FUNCTION_ID, setTelemetryFlusher } from './telemetry';
import { redact, redactAttributes, redactString } from './telemetry-redact';

// Loaded only from src/instrumentation.ts, and only when LANGFUSE_ENABLED is on.

/**
 * Langfuse's `mask` only covers its own input and output attributes. The AI SDK
 * also writes messages and tool arguments to `gen_ai.*` attributes, so every
 * span is filtered by key allow-list here before Langfuse sees it.
 */
export class RedactingSpanProcessor implements SpanProcessor {
  constructor(private readonly inner: SpanProcessor) {}

  onStart(span: Span, parentContext: Context): void {
    this.inner.onStart(span, parentContext);
  }

  onEnd(span: ReadableSpan): void {
    const attrs = span.attributes as Record<string, unknown>;
    const safe = redactAttributes(attrs);
    for (const key of Object.keys(attrs)) delete attrs[key];
    Object.assign(attrs, safe);

    for (const event of span.events) {
      if (event.attributes) {
        const ev = event.attributes as Record<string, unknown>;
        const evSafe = redactAttributes(ev);
        for (const key of Object.keys(ev)) delete ev[key];
        Object.assign(ev, evSafe);
      }
    }
    if (span.status.message) (span.status as { message?: string }).message = redactString(span.status.message);

    this.inner.onEnd(span);
  }

  forceFlush(): Promise<void> {
    return this.inner.forceFlush();
  }

  shutdown(): Promise<void> {
    return this.inner.shutdown();
  }
}

export function createAgentSpanProcessor(exporter?: SpanExporter): RedactingSpanProcessor {
  return new RedactingSpanProcessor(
    new LangfuseSpanProcessor({
      exporter,
      mask: ({ data }) => redact(data),
      environment: process.env.VERCEL_ENV || process.env.NODE_ENV,
    }),
  );
}

/** Register the tracer provider and the AI SDK integration. Call once per process. */
export function setupAgentTelemetry(options: { exporter?: SpanExporter } = {}) {
  const processor = createAgentSpanProcessor(options.exporter);
  const provider = new NodeTracerProvider({ spanProcessors: [processor] });
  provider.register();

  registerTelemetry(
    new OpenTelemetry({
      tracer: provider.getTracer('ai'),
      agentSpanName: 'functionId',
      enrichSpan: ({ spanType, runtimeContext }) => {
        if (spanType !== 'operation') return undefined;
        const sessionId = runtimeContext?.sessionId;
        return {
          'langfuse.trace.name': AGENT_FUNCTION_ID,
          ...(typeof sessionId === 'string' ? { 'langfuse.session.id': sessionId } : {}),
        };
      },
    }),
  );
  setTelemetryFlusher(() => processor.forceFlush());
  return { provider, processor };
}
