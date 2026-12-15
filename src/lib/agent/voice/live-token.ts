import type { TOOL_NAMES } from '../tools';
import { LIMITS } from '../config';
import { VOICE_LIMITS, getVoiceModelId, liveEndpoints } from './config';
import { buildVoicePrompt } from './prompt';

// Declarations only tell the model what it may ask for. Every argument is
// validated again by the text agent's schemas when the tool route runs the call.
const FUNCTION_DECLARATIONS: Array<{ name: (typeof TOOL_NAMES)[number]; description: string; parameters: object }> = [
  {
    name: 'get_free_slots',
    description: "List the owner's free 30-minute call slots for the next 14 days, in Perth time. The website shows them on screen too.",
    parameters: {
      type: 'OBJECT',
      properties: {
        within_days: { type: 'INTEGER', description: `Optional. Only slots within this many days, 1 to ${LIMITS.horizonDays}.` },
      },
    },
  },
  {
    name: 'request_booking',
    description:
      'Ask the owner for a call. This only sends a PENDING request that the owner must confirm. ' +
      'Call it only after the visitor gave all four details and agreed to the time.',
    parameters: {
      type: 'OBJECT',
      properties: {
        visitor_name: { type: 'STRING', description: "The visitor's name." },
        visitor_email: { type: 'STRING', description: "The visitor's email address." },
        topic: { type: 'STRING', description: 'What the call is about, 5 to 300 characters.' },
        slot_start: { type: 'STRING', description: 'The start value copied exactly from get_free_slots.' },
      },
      required: ['visitor_name', 'visitor_email', 'topic', 'slot_start'],
    },
  },
];

/** The whole Live configuration. It is sealed into the token, so the browser cannot change it. */
export function buildLiveSetup() {
  return {
    model: getVoiceModelId(),
    generationConfig: { responseModalities: ['AUDIO'] },
    systemInstruction: { parts: [{ text: buildVoicePrompt() }] },
    tools: [{ functionDeclarations: FUNCTION_DECLARATIONS }],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
  };
}

/**
 * Mint a single-use token. There is no fieldMask on purpose: with a setup and no
 * mask, Google takes the whole configuration from the token and ignores the one
 * the browser sends. Throws with a status only, never with a response body.
 */
export async function mintLiveToken(apiKey: string, now: number, fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchFn(liveEndpoints().mintUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      uses: 1,
      expireTime: new Date(now + VOICE_LIMITS.callSeconds * 1000).toISOString(),
      newSessionExpireTime: new Date(now + VOICE_LIMITS.connectSeconds * 1000).toISOString(),
      bidiGenerateContentSetup: buildLiveSetup(),
    }),
    signal: AbortSignal.timeout(VOICE_LIMITS.mintTimeoutMs),
  });
  if (!res.ok) throw new Error(`mint_status_${res.status}`);
  const { name } = (await res.json()) as { name?: unknown };
  if (typeof name !== 'string' || !name) throw new Error('mint_no_token');
  return name;
}
