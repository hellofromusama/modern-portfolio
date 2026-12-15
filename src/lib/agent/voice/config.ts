import { isAgentEnabled, isProduction } from '../config';

export const VOICE_LIMITS = {
  /** Hard length of one call. The ephemeral token expires at the same moment. */
  callSeconds: 180,
  /** The browser must open the Live session within this time after the token is minted. */
  connectSeconds: 60,
  callsPerVisitorPerDay: 2,
  siteMinutesPerDay: 30,
  /** Tool calls accepted for one call. */
  toolCallsPerCall: 12,
  /** Tool results may land a little after the call limit. */
  sessionGraceSeconds: 30,
  mintAttempts: { limit: 10, windowMs: 60 * 60 * 1000 },
  mintTimeoutMs: 8_000,
  maxToolBodyBytes: 8 * 1024,
} as const;

/** The voice call needs the assistant itself to be on as well. */
export function isVoiceEnabled(): boolean {
  return isAgentEnabled() && process.env.AGENT_VOICE_ENABLED === 'true';
}

export function getVoiceModelId(): string {
  const id = process.env.VOICE_MODEL_ID?.trim() || 'models/gemini-2.5-flash-native-audio-latest';
  return id.startsWith('models/') ? id : `models/${id}`;
}

const GOOGLE_ORIGIN = 'https://generativelanguage.googleapis.com';

/**
 * Local testing only: VOICE_LIVE_ORIGIN points both the token request and the
 * WebSocket at a mock. Ignored in production, and never anything but loopback,
 * because the API key is sent to this origin.
 */
function liveOrigin(): string {
  const override = process.env.VOICE_LIVE_ORIGIN?.trim();
  if (override && !isProduction() && /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(override)) return override;
  return GOOGLE_ORIGIN;
}

export function liveEndpoints(): { mintUrl: string; wsUrl: string } {
  const version = process.env.VOICE_LIVE_API_VERSION?.trim() === 'v1beta' ? 'v1beta' : 'v1alpha';
  const origin = liveOrigin();
  return {
    mintUrl: `${origin}/${version}/auth_tokens`,
    wsUrl: `${origin.replace(/^http/, 'ws')}/ws/google.ai.generativelanguage.${version}.GenerativeService.BidiGenerateContentConstrained`,
  };
}
