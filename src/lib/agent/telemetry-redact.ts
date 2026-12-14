import { createHash } from 'node:crypto';
import { TOOL_NAMES } from './tools';

// Redaction for everything the assistant sends to Langfuse.
// Pure functions only: no I/O, no clock, no env reads.
//
// Objects are filtered by a key ALLOW-list. A key that is not listed below is
// dropped, so a new tool field never leaks by default. Strings that survive are
// scrubbed for emails, signed tokens, JWT-like tokens and IP addresses.
// Message text (`content`) is replaced by its length: a name typed into the
// chat, or echoed back by the model, cannot be detected reliably, so no free
// text is exported at all. Structure, tool calls and tool results remain.

export const MAX_STRING = 4000;
const MAX_DEPTH = 12;
const MAX_ITEMS = 200;

/** Object keys that may reach telemetry. Everything else is dropped. */
const ALLOWED_KEYS = new Set([
  // GenAI SemConv message format
  'role',
  'parts',
  'type',
  'content',
  'id',
  'arguments',
  'response',
  'finish_reason',
  'modality',
  // AI SDK tool call shapes
  'toolName',
  'toolCallId',
  'input',
  'output',
  // get_free_slots input and output
  'within_days',
  'status',
  'code',
  'fields',
  'timezone',
  'slot_minutes',
  'slots',
  'slot',
  'start',
  'end',
  'label',
  'message',
  // request_booking input: only the slot, never name, email or topic
  'slot_start',
]);

/** `name` is kept only when it is one of the agent's tool names. */
const KNOWN_NAMES = new Set<string>(TOOL_NAMES);

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const JWT_LIKE = /\beyJ[A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+){0,2}/g;
const SIGNED_TOKEN = /\b[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g;
const TOKEN_PARAM = /([?&](?:token|sig|signature)=)[^&\s"'#]+/gi;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;
const IPV6 = /\b(?:[0-9A-Fa-f]{1,4}:){5,7}[0-9A-Fa-f]{1,4}\b|\b[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*::(?:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4})*)?/g;

/** Scrub one string. Bounded in length before any regex runs. */
export function redactString(input: string): string {
  const head = input.length > MAX_STRING + 256 ? input.slice(0, MAX_STRING + 256) : input;
  let out = head
    .replace(TOKEN_PARAM, '$1[token]')
    .replace(EMAIL, '[email]')
    .replace(JWT_LIKE, '[token]')
    .replace(SIGNED_TOKEN, '[token]')
    .replace(IPV4, '[ip]')
    .replace(IPV6, '[ip]');
  if (input.length > MAX_STRING) out = `${out.slice(0, MAX_STRING)}...[truncated]`;
  return out;
}

function looksLikeJson(s: string): boolean {
  const t = s.trimStart();
  return t.startsWith('{') || t.startsWith('[');
}

function redactValue(value: unknown, depth: number): unknown {
  if (value === null) return null;
  switch (typeof value) {
    case 'number':
      return Number.isFinite(value) ? value : null;
    case 'boolean':
      return value;
    case 'string': {
      // Tool arguments and results often arrive as JSON text: redact the parsed
      // object by key, then encode it again.
      if (looksLikeJson(value) && value.length <= MAX_STRING * 8) {
        try {
          return JSON.stringify(redactValue(JSON.parse(value), depth + 1));
        } catch {
          // Not JSON after all: fall through to plain string scrubbing.
        }
      }
      return redactString(value);
    }
    case 'object':
      break;
    default:
      // undefined, bigint, symbol, function: never exported.
      return undefined;
  }
  if (depth >= MAX_DEPTH) return '[depth]';
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ITEMS)
      .map((v) => redactValue(v, depth + 1))
      .filter((v) => v !== undefined);
  }
  if (value instanceof Date) return value.toISOString();

  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'name') {
      if (typeof v === 'string' && KNOWN_NAMES.has(v)) out.name = v;
      continue;
    }
    if (!ALLOWED_KEYS.has(key)) continue;
    if (key === 'content' && typeof v === 'string') {
      out.content = `[text ${v.length} chars]`;
      continue;
    }
    const r = redactValue(v, depth + 1);
    if (r !== undefined) out[key] = r;
  }
  return out;
}

/**
 * Remove personal data from any value before it leaves the server.
 * Used as the Langfuse span processor `mask` and for every span attribute.
 */
export function redact(value: unknown): unknown {
  return redactValue(value, 0);
}

// ---- Span attributes ----------------------------------------------------

export type AttrValue = string | number | boolean | Array<string | number | boolean | null>;

/** Attributes kept as they are (ids, model, counts, timings, status). */
const KEEP_ATTRS = new Set([
  'gen_ai.operation.name',
  'gen_ai.provider.name',
  'gen_ai.request.model',
  'gen_ai.response.model',
  'gen_ai.agent.name',
  'gen_ai.response.finish_reasons',
  'gen_ai.request.temperature',
  'gen_ai.request.max_tokens',
  'gen_ai.tool.name',
  'gen_ai.tool.call.id',
  'gen_ai.tool.type',
  'gen_ai.execute_tool.duration',
  'langfuse.session.id',
  'langfuse.trace.name',
  'langfuse.observation.type',
  'langfuse.environment',
  'langfuse.release',
]);
const KEEP_PREFIXES = ['gen_ai.usage.', 'gen_ai.client.operation.'];

/** Attributes whose JSON content is kept after key-based redaction. */
const CONTENT_ATTRS = new Set([
  'gen_ai.input.messages',
  'gen_ai.output.messages',
  'gen_ai.tool.call.arguments',
  'gen_ai.tool.call.result',
  'langfuse.observation.input',
  'langfuse.observation.output',
  'langfuse.trace.input',
  'langfuse.trace.output',
]);

function keepPrimitive(v: unknown): AttrValue | undefined {
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return redactString(v);
  if (Array.isArray(v)) {
    return v
      .slice(0, MAX_ITEMS)
      .map((x) => (typeof x === 'string' ? redactString(x) : typeof x === 'number' || typeof x === 'boolean' ? x : null));
  }
  return undefined;
}

/**
 * Filter span attributes by key allow-list. Unknown attributes are dropped,
 * content attributes are redacted by `redact`, known safe ones pass through.
 */
export function redactAttributes(attrs: Record<string, unknown>): Record<string, AttrValue> {
  const out: Record<string, AttrValue> = {};
  for (const [key, v] of Object.entries(attrs)) {
    if (KEEP_ATTRS.has(key) || KEEP_PREFIXES.some((p) => key.startsWith(p))) {
      const kept = keepPrimitive(v);
      if (kept !== undefined) out[key] = kept;
    } else if (CONTENT_ATTRS.has(key) && typeof v === 'string') {
      const r = redact(v);
      if (typeof r === 'string') out[key] = r;
    }
  }
  return out;
}

// ---- Session id ---------------------------------------------------------

/**
 * A daily, salted, one-way id for a visitor's chats, so turns from one
 * visitor group into one session without the IP ever leaving the server.
 * Returns undefined when there is no salt: a bare hash of an IP is reversible.
 */
export function hashedSessionId(ip: string, salt: string | undefined, now: Date): string | undefined {
  if (!salt) return undefined;
  const day = now.toISOString().slice(0, 10);
  return createHash('sha256').update(`${day}\u0000${salt}\u0000${ip}`).digest('hex').slice(0, 16);
}
