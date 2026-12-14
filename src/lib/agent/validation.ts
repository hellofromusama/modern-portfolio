import { z } from 'zod';
import { LIMITS } from './config';

// Strict input validation shared by the route and the tools.

// Control characters (including CR/LF) are never allowed in short fields.
const CONTROL = /[\u0000-\u001f\u007f]/;

function shortText(min: number, max: number) {
  return z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !CONTROL.test(v), 'control characters are not allowed')
    .refine((v) => !/[<>]/.test(v), 'angle brackets are not allowed');
}

/** The only fields request_booking accepts. Unknown keys are dropped. */
export const bookingInputSchema = z.object({
  visitor_name: shortText(1, 80),
  visitor_email: z.string().trim().max(254).pipe(z.email()),
  topic: shortText(5, 300),
  // Free text on purpose: the server resolves it to a free slot (see resolveSlot).
  slot_start: z.string().trim().min(1).max(60),
});
export type BookingInput = z.infer<typeof bookingInputSchema>;

export const freeSlotsInputSchema = z.object({
  within_days: z.number().int().min(1).max(LIMITS.horizonDays).optional(),
});

// -- chat request body -------------------------------------------------------

const rawBodySchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.string(),
        parts: z.array(z.object({ type: z.string() }).loose()).max(32),
      }),
    )
    .min(1)
    .max(LIMITS.maxMessages),
});

export interface CleanMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: Array<{ type: 'text'; text: string }>;
}

export type ParseChatResult =
  | { ok: true; messages: CleanMessage[] }
  | { ok: false; status: 400 | 413; error: string };

function stripControl(text: string): string {
  // Keep tab and newline, drop every other control character.
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/**
 * Reduce a client-supplied conversation to plain user/assistant text.
 * The client is untrusted: system roles, tool calls, tool results and every
 * non-text part are dropped, so history can never be used to forge tool output
 * or smuggle in instructions with elevated authority.
 */
export function parseChatBody(body: unknown): ParseChatResult {
  const raw = rawBodySchema.safeParse(body);
  if (!raw.success) {
    const tooMany = raw.error.issues.some((i) => i.code === 'too_big');
    return { ok: false, status: tooMany ? 413 : 400, error: tooMany ? 'too_many_messages' : 'invalid_request' };
  }

  const messages: CleanMessage[] = [];
  let total = 0;
  for (const [i, m] of raw.data.messages.entries()) {
    if (m.role !== 'user' && m.role !== 'assistant') {
      return { ok: false, status: 400, error: 'invalid_role' };
    }
    const text = stripControl(
      m.parts
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text' && typeof (p as { text?: unknown }).text === 'string')
        .map((p) => p.text)
        .join('\n'),
    ).trim();
    const max = m.role === 'user' ? LIMITS.maxUserChars : LIMITS.maxAssistantChars;
    if (text.length > max) return { ok: false, status: 413, error: 'message_too_long' };
    if (!text) continue; // e.g. an assistant turn that only held a tool call
    total += text.length;
    messages.push({ id: `m${i}`, role: m.role, parts: [{ type: 'text', text }] });
  }
  if (total > LIMITS.maxTotalChars) return { ok: false, status: 413, error: 'conversation_too_long' };
  if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
    return { ok: false, status: 400, error: 'last_message_must_be_user' };
  }
  return { ok: true, messages };
}
