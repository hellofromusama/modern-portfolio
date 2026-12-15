import { convertToModelMessages, createUIMessageStreamResponse, isStepCount, streamText, toUIMessageStream, type LanguageModel, type UIMessage } from 'ai';
import { LIMITS, isAgentEnabled, isProduction } from './config';
import type { AgentRuntime } from './runtime';
import type { FreeBusyReader } from './calendar/types';
import { buildSystemPrompt } from './prompt';
import { createContentTools, getEnabledContentTools } from './content-tools';
import { sanitizeUiStream } from './output';
import { clientKey } from './rate-limit';
import { createAgentTools, type AgentToolDeps } from './tools';
import { parseChatBody } from './validation';
import { agentLog } from './log';
import { agentTelemetryOptions, scheduleTelemetryFlush } from './telemetry';
import { stopAfterSlots } from './stop';

export function json(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

/** Public origin for the owner's confirm link. Dev may fall back to the request origin. */
export function publicBaseUrl(req: Request): string | undefined {
  const configured = process.env.AGENT_PUBLIC_BASE_URL?.trim();
  if (configured) return configured;
  if (!isProduction()) return new URL(req.url).origin;
  return undefined;
}

/**
 * The POST handler body, with every external dependency passed in so tests can
 * drive it with a stub model and fake adapters.
 */
export async function handleAgentRequest(req: Request, runtime: AgentRuntime): Promise<Response> {
  if (!isAgentEnabled()) return json(404, { error: 'not_found' });

  const ip = clientKey(req.headers);
  const limit = runtime.chatLimiter.check(ip);
  if (!limit.allowed) {
    agentLog('chat_rate_limited');
    return json(429, { error: 'rate_limited' }, { 'Retry-After': String(Math.ceil(limit.retryAfterMs / 1000)) });
  }

  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > LIMITS.maxBodyBytes) return json(413, { error: 'body_too_large' });
  const raw = await req.text();
  if (raw.length > LIMITS.maxBodyBytes) return json(413, { error: 'body_too_large' });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: 'invalid_json' });
  }
  const parsed = parseChatBody(body);
  if (!parsed.ok) return json(parsed.status, { error: parsed.error });

  const model: LanguageModel | null = await runtime.getModel();
  if (!model) {
    agentLog('model_not_configured');
    return json(503, { error: 'agent_not_configured' });
  }

  let calendar: FreeBusyReader;
  try {
    calendar = runtime.getCalendar();
  } catch {
    agentLog('calendar_not_configured');
    return json(503, { error: 'agent_not_configured' });
  }

  const toolDeps: AgentToolDeps = {
    calendar,
    getNotifier: runtime.getNotifier,
    secret: process.env.AGENT_CONFIRM_SECRET,
    baseUrl: publicBaseUrl(req),
    clientKey: ip,
    bookingPerIp: runtime.bookingPerIpLimiter,
    bookingGlobal: runtime.bookingGlobalLimiter,
    now: runtime.now,
  };
  // Booking tools are always on. A content tool is added only when AGENT_TOOLS_ENABLED
  // names it, and the prompt describes only the tools that are on.
  const contentTools = getEnabledContentTools();
  const tools = { ...createAgentTools(toolDeps), ...createContentTools(toolDeps, contentTools) };

  // Langfuse tracing: explicitly off unless LANGFUSE_ENABLED is on. The IP is
  // only used here to derive a salted, hashed session id.
  const telemetry = agentTelemetryOptions(ip, runtime.now ? runtime.now() : new Date());

  const result = streamText({
    ...telemetry,
    model,
    instructions: buildSystemPrompt(contentTools),
    messages: await convertToModelMessages(parsed.messages as UIMessage[]),
    tools,
    stopWhen: [isStepCount(LIMITS.maxSteps), stopAfterSlots],
    maxOutputTokens: LIMITS.maxOutputTokens,
    temperature: 0.3,
    timeout: { totalMs: LIMITS.requestTimeoutMs },
    abortSignal: req.signal,
    onError: ({ error }) => {
      agentLog('model_error', { name: error instanceof Error ? error.name.slice(0, 30) : 'unknown' });
    },
  });

  const stream = toUIMessageStream({
    stream: result.stream,
    onError: () => 'The assistant had a problem. Please try again, or use the contact form.',
  }).pipeThrough(sanitizeUiStream());

  if (telemetry.telemetry.isEnabled) scheduleTelemetryFlush();

  return createUIMessageStreamResponse({ stream, headers: { 'Cache-Control': 'no-store' } });
}
