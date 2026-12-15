import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUARDRAILS, KNOWLEDGE, ROLE } from '@/lib/agent/prompt';
import { bookingInputSchema } from '@/lib/agent/validation';
import { handleVoiceToken, handleVoiceTool } from '@/lib/agent/voice/handler';
import { buildVoicePrompt } from '@/lib/agent/voice/prompt';
import { NOW } from '../agent/helpers';
import { KEY, TOKEN, makeVoiceRuntime, post, voiceEnv } from './helpers';

beforeEach(voiceEnv);
afterEach(() => vi.unstubAllEnvs());

const sentBody = (mint: ReturnType<typeof makeVoiceRuntime>['mint'], i = 0) => JSON.parse(String(mint.mock.calls[i][1]?.body));

describe('POST /api/agent/voice/token', () => {
  it('answers 404 unless both switches are exactly "true"', async () => {
    const { runtime, mint } = makeVoiceRuntime();
    for (const [agent, voice] of [['true', ''], ['true', 'false'], ['true', '1'], ['', 'true']]) {
      vi.stubEnv('NEXT_PUBLIC_AGENT_ENABLED', agent);
      vi.stubEnv('AGENT_VOICE_ENABLED', voice);
      expect((await handleVoiceToken(post('token'), runtime)).status).toBe(404);
      expect((await handleVoiceTool(post('tool', {}), runtime)).status).toBe(404);
    }
    expect(mint).not.toHaveBeenCalled();
  });

  it('returns the ephemeral token and never the real key', async () => {
    const { runtime, mint } = makeVoiceRuntime();
    const res = await handleVoiceToken(post('token'), runtime);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const body = JSON.parse(text);
    expect(Object.keys(body).sort()).toEqual(['callSeconds', 'model', 'session', 'token', 'wsUrl']);
    expect(body).toMatchObject({ token: TOKEN, callSeconds: 180, model: 'models/gemini-2.5-flash-native-audio-latest' });
    expect(body.wsUrl).toMatch(/^wss:\/\/generativelanguage\.googleapis\.com\/ws\/.*BidiGenerateContentConstrained$/);
    const [url, init] = mint.mock.calls[0];
    expect(String(url)).not.toContain(KEY);
    expect(new Headers(init?.headers).get('x-goog-api-key')).toBe(KEY);
  });

  it('locks one use, three minutes, the model, the instruction and exactly two tools', async () => {
    const { runtime, mint } = makeVoiceRuntime();
    vi.stubEnv('VOICE_MODEL_ID', 'gemini-3.8-live');
    await handleVoiceToken(post('token'), runtime);
    const body = sentBody(mint);
    expect(body.uses).toBe(1);
    expect(body.expireTime).toBe(new Date(NOW.getTime() + 180_000).toISOString());
    expect(body.newSessionExpireTime).toBe(new Date(NOW.getTime() + 60_000).toISOString());
    // A field mask would let the browser set every field that is not listed.
    expect(body).not.toHaveProperty('fieldMask');
    const setup = body.bidiGenerateContentSetup;
    expect(setup.model).toBe('models/gemini-3.8-live');
    expect(setup.systemInstruction.parts[0].text).toBe(buildVoicePrompt());
    expect(setup.tools).toHaveLength(1);
    expect(Object.keys(setup.tools[0])).toEqual(['functionDeclarations']);
    const declared = setup.tools[0].functionDeclarations;
    expect(declared.map((d: { name: string }) => d.name)).toEqual(['get_free_slots', 'request_booking']);
    // The declaration and the validating schema must not drift apart.
    expect(Object.keys(declared[1].parameters.properties)).toEqual(Object.keys(bookingInputSchema.shape));
  });

  it('returns the busy reason at the visitor cap and at the site cap', async () => {
    const { runtime, mint } = makeVoiceRuntime();
    for (let i = 0; i < 2; i++) expect((await handleVoiceToken(post('token'), runtime)).status).toBe(200);
    const third = await handleVoiceToken(post('token'), runtime);
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: 'voice_busy', reason: 'visitor_daily_cap' });

    for (let i = 0; i < 8; i++) expect((await handleVoiceToken(post('token', undefined, `198.51.100.${i}`), runtime)).status).toBe(200);
    const eleventh = await handleVoiceToken(post('token', undefined, '198.51.100.99'), runtime);
    expect(eleventh.status).toBe(429);
    expect(await eleventh.json()).toEqual({ error: 'voice_busy', reason: 'site_daily_cap' });
    expect(mint).toHaveBeenCalledTimes(10);
  });

  it('does not charge a call when minting fails, hides the cause, and limits retries', async () => {
    const { runtime, mint } = makeVoiceRuntime();
    mint.mockImplementation(async () => new Response(`bad key ${KEY}`, { status: 400 }));
    for (let i = 0; i < 10; i++) {
      const res = await handleVoiceToken(post('token'), runtime);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: 'voice_unavailable' });
    }
    expect(await (await handleVoiceToken(post('token'), runtime)).json()).toEqual({ error: 'voice_busy', reason: 'too_many_attempts' });
    expect(mint).toHaveBeenCalledTimes(10);
  });

  it('answers 503 without a key or a signing secret', async () => {
    const { runtime } = makeVoiceRuntime();
    vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', '');
    expect((await handleVoiceToken(post('token'), runtime)).status).toBe(503);
    voiceEnv();
    vi.stubEnv('AGENT_CONFIRM_SECRET', 'short');
    expect((await handleVoiceToken(post('token'), runtime)).status).toBe(503);
  });

  it('sends the key to a mock origin only on loopback and never in production', async () => {
    const target = async (origin: string, nodeEnv: string) => {
      vi.stubEnv('VOICE_LIVE_ORIGIN', origin);
      vi.stubEnv('NODE_ENV', nodeEnv);
      const { runtime, mint } = makeVoiceRuntime();
      await handleVoiceToken(post('token'), runtime);
      return new URL(String(mint.mock.calls[0][0])).origin;
    };
    const google = 'https://generativelanguage.googleapis.com';
    expect(await target('http://127.0.0.1:3425', 'development')).toBe('http://127.0.0.1:3425');
    expect(await target('http://127.0.0.1:3425', 'production')).toBe(google);
    expect(await target('http://evil.example', 'development')).toBe(google);
    expect(await target('http://127.0.0.1:80@evil.example', 'development')).toBe(google);
  });
});

describe('voice prompt', () => {
  it('keeps the text agent role, knowledge and guard rails word for word', () => {
    for (const part of [ROLE, KNOWLEDGE, GUARDRAILS]) expect(buildVoicePrompt()).toContain(part);
  });

  it('adds voice style and no private data', () => {
    const prompt = buildVoicePrompt();
    expect(prompt).toContain('Ask one question at a time');
    expect(prompt).toContain('say the chosen day and time aloud and wait for a clear yes');
    expect(prompt).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+|\+?\d[\d\s()-]{7,}\d|\$\s?\d|—/);
  });
});
