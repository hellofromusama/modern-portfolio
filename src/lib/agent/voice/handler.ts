import { z } from 'zod';
import { json, publicBaseUrl } from '../handler';
import { agentLog } from '../log';
import { SlidingWindowLimiter, clientKey } from '../rate-limit';
import { defaultRuntime, type AgentRuntime } from '../runtime';
import { hashedSessionId } from '../telemetry-redact';
import { TOOL_NAMES, createAgentTools } from '../tools';
import { VoiceCaps } from './caps';
import { VOICE_LIMITS, getVoiceModelId, isVoiceEnabled, liveEndpoints } from './config';
import { mintLiveToken } from './live-token';
import { createVoiceSession, hasSessionSecret, verifyVoiceSession } from './session';

export interface VoiceRuntime {
  agent: AgentRuntime;
  caps: VoiceCaps;
  mintLimiter: SlidingWindowLimiter;
  toolLimiter: SlidingWindowLimiter;
  fetch?: typeof fetch;
}

const shared = {
  caps: new VoiceCaps(),
  mintLimiter: new SlidingWindowLimiter(VOICE_LIMITS.mintAttempts.limit, VOICE_LIMITS.mintAttempts.windowMs),
  toolLimiter: new SlidingWindowLimiter(
    VOICE_LIMITS.toolCallsPerCall,
    (VOICE_LIMITS.callSeconds + VOICE_LIMITS.sessionGraceSeconds) * 1000,
  ),
};

export function defaultVoiceRuntime(): VoiceRuntime {
  return { agent: defaultRuntime(), ...shared };
}

const clock = (runtime: VoiceRuntime) => (runtime.agent.now ? runtime.agent.now() : new Date()).getTime();

/** POST /api/agent/voice/token: check the caps, then mint a locked single-use Live token. */
export async function handleVoiceToken(req: Request, runtime: VoiceRuntime): Promise<Response> {
  if (!isVoiceEnabled()) return json(404, { error: 'not_found' });

  const secret = process.env.AGENT_CONFIRM_SECRET;
  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  if (!apiKey || !hasSessionSecret(secret)) {
    agentLog('voice_not_configured');
    return json(503, { error: 'voice_not_configured' });
  }

  const now = clock(runtime);
  // The fixed date keeps the hash stable, so the 24 hour window does not reset at midnight.
  const visitor = hashedSessionId(clientKey(req.headers), secret, new Date(0)) as string;
  if (!runtime.mintLimiter.check(visitor, now).allowed) {
    agentLog('voice_busy', { reason: 'too_many_attempts' });
    return json(429, { error: 'voice_busy', reason: 'too_many_attempts' });
  }
  const cap = runtime.caps.reserve(visitor, now);
  if (!cap.ok) {
    agentLog('voice_busy', { reason: cap.reason });
    return json(429, { error: 'voice_busy', reason: cap.reason });
  }

  try {
    const token = await mintLiveToken(apiKey, now, runtime.fetch);
    agentLog('voice_call_started');
    return json(200, {
      token,
      wsUrl: liveEndpoints().wsUrl,
      model: getVoiceModelId(),
      session: createVoiceSession(secret, now + (VOICE_LIMITS.callSeconds + VOICE_LIMITS.sessionGraceSeconds) * 1000),
      callSeconds: VOICE_LIMITS.callSeconds,
    });
  } catch (error) {
    runtime.caps.release(visitor, now);
    const reason = error instanceof Error && error.message.startsWith('mint_') ? error.message : 'mint_unreachable';
    agentLog('voice_mint_failed', { reason });
    return json(502, { error: 'voice_unavailable' });
  }
}

const toolBodySchema = z.object({
  session: z.string().max(200),
  name: z.enum(TOOL_NAMES),
  args: z.record(z.string(), z.unknown()).default({}),
});

/**
 * POST /api/agent/voice/tool: run one Live tool call with the text agent's own tools.
 * The model and the browser are both untrusted: the tools validate every field.
 */
export async function handleVoiceTool(req: Request, runtime: VoiceRuntime): Promise<Response> {
  if (!isVoiceEnabled()) return json(404, { error: 'not_found' });

  const secret = process.env.AGENT_CONFIRM_SECRET;
  if (!hasSessionSecret(secret)) return json(503, { error: 'voice_not_configured' });

  const raw = await req.text();
  if (raw.length > VOICE_LIMITS.maxToolBodyBytes) return json(413, { error: 'body_too_large' });
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: 'invalid_json' });
  }
  const parsed = toolBodySchema.safeParse(body);
  if (!parsed.success) return json(400, { error: 'invalid_request' });

  const now = clock(runtime);
  const sessionId = verifyVoiceSession(parsed.data.session, secret, now);
  if (!sessionId) return json(401, { error: 'unknown_session' });
  if (!runtime.toolLimiter.check(sessionId, now).allowed) return json(429, { error: 'too_many_tool_calls' });

  let calendar;
  try {
    calendar = runtime.agent.getCalendar();
  } catch {
    agentLog('calendar_not_configured');
    return json(503, { error: 'agent_not_configured' });
  }

  const tools = createAgentTools({
    calendar,
    getNotifier: runtime.agent.getNotifier,
    secret,
    baseUrl: publicBaseUrl(req),
    clientKey: clientKey(req.headers),
    bookingPerIp: runtime.agent.bookingPerIpLimiter,
    bookingGlobal: runtime.agent.bookingGlobalLimiter,
    now: runtime.agent.now,
  });
  const run = tools[parsed.data.name].execute as (input: unknown, options: unknown) => Promise<unknown>;
  const result = await run(parsed.data.args, { toolCallId: sessionId, messages: [] });
  return json(200, { result });
}
