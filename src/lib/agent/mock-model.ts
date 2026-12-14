import { MockLanguageModelV4 } from 'ai/test';
import { BOOKING_MESSAGE_PATTERN } from './chat-ui';

// Scripted stand-in for Gemini, used only when AGENT_LLM=mock outside production.
// It lets the whole flow (route, tools, notify, confirm) run with no API key.
// It is deliberately dumb: keyword routing, fixed phrases.

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

type Chunk =
  | { type: 'text-start'; id: string }
  | { type: 'text-delta'; id: string; delta: string }
  | { type: 'text-end'; id: string }
  | { type: 'tool-call'; toolCallId: string; toolName: string; input: string }
  | { type: 'finish'; finishReason: { unified: 'stop' | 'tool-calls'; raw: undefined }; usage: typeof usage };

function textChunks(text: string): Chunk[] {
  return [
    { type: 'text-start', id: 't1' },
    { type: 'text-delta', id: 't1', delta: text },
    { type: 'text-end', id: 't1' },
    { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage },
  ];
}

function toolChunks(toolName: string, input: unknown): Chunk[] {
  return [
    { type: 'tool-call', toolCallId: `call-${Date.now()}`, toolName, input: JSON.stringify(input) },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage },
  ];
}

interface PromptPart {
  type: string;
  toolName?: string;
  text?: string;
  output?: { type: string; value?: unknown };
}
interface PromptMessage {
  role: string;
  content: string | PromptPart[];
}

// Content tools (dev only): a fixed keyword routes to each one, and only when
// the handler registered that tool (AGENT_TOOLS_ENABLED).
const CONTENT_ROUTES: Array<[RegExp, string, (m: RegExpExecArray) => unknown]> = [
  [/(?:explain|about) project\s+(.+)/i, 'project_explainer', (m) => ({ project: m[1].trim().slice(0, 100) })],
  [/\bskills?\b/i, 'skills_overview', () => ({})],
  [/\btimeline\b/i, 'project_timeline', () => ({})],
  [/\b(resume|cv)\b/i, 'resume_link', () => ({})],
  [/\b(next availability|when (is he|are you) free|earliest)\b/i, 'next_availability', () => ({})],
  [/\b(how are you built|architecture)\b/i, 'architecture_explainer', () => ({})],
];

const CONTENT_REPLIES: Record<string, string> = {
  project_explainer: 'Here is that project.',
  skills_overview: 'Here are the skills listed on the site.',
  project_timeline: 'Here are the projects in order.',
  resume_link: 'Here is the resume.',
  next_availability: 'Here is when the owner is free next.',
  architecture_explainer: 'Here is how this assistant is built.',
};

function plan(prompt: PromptMessage[], toolNames: string[] = []): Chunk[] {
  const last = prompt[prompt.length - 1];
  if (last?.role === 'tool' && Array.isArray(last.content)) {
    const part = last.content.find((p) => p.type === 'tool-result');
    const raw = part?.output?.value;
    const value = (typeof raw === 'string' ? safeJson(raw) : raw) as
      | { status?: string; slots?: Array<{ label: string }>; code?: string }
      | undefined;
    if (part?.toolName && CONTENT_REPLIES[part.toolName]) {
      if (value?.status === 'not_found') return textChunks('I could not find that project. These are the projects on the site.');
      if (value?.status === 'ok') return textChunks(CONTENT_REPLIES[part.toolName]);
    }
    if (value?.status === 'ok') {
      // Mirrors the prompt rule: the widget shows the slots as chips, so no list in text.
      return textChunks(
        (value.slots ?? []).length > 0
          ? 'Here are the free times in Perth time. Tap one to request it.'
          : 'There are no free times in the next 14 days. You can use the contact form at /contact.',
      );
    }
    if (value?.status === 'pending') {
      return textChunks('Request sent. The call is not booked until the owner confirms by email.');
    }
    return textChunks(`I could not complete that (${value?.code ?? 'error'}). You can use the contact form at /contact.`);
  }

  const userText = [...prompt]
    .reverse()
    .find((m) => m.role === 'user')
    ?.content;
  const text = Array.isArray(userText) ? userText.map((p) => p.text ?? '').join('\n') : String(userText ?? '');

  const book = /^BOOK\s+([^|]+)\|([^|]+)\|([^|]+)\|(\S+)\s*$/i.exec(text.trim());
  const form = BOOKING_MESSAGE_PATTERN.exec(text);
  if (form) {
    return toolChunks('request_booking', {
      visitor_name: form[2].trim(),
      visitor_email: form[3].trim(),
      topic: form[4].trim(),
      slot_start: form[1].trim(),
    });
  }
  if (book) {
    return toolChunks('request_booking', {
      visitor_name: book[1].trim(),
      visitor_email: book[2].trim(),
      topic: book[3].trim(),
      slot_start: book[4].trim(),
    });
  }
  for (const [re, name, input] of CONTENT_ROUTES) {
    const m = re.exec(text);
    if (m && toolNames.includes(name)) return toolChunks(name, input(m));
  }

  if (/slot|free|availab|book|call|meet/i.test(text)) return toolChunks('get_free_slots', {});
  return textChunks('I do not know that. I can share what is on this site, or you can use the contact form at /contact.');
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

export function createScriptedModel() {
  return new MockLanguageModelV4({
    doStream: async ({ prompt, tools }) => ({
      stream: new ReadableStream({
        start(controller) {
          for (const chunk of plan(prompt as unknown as PromptMessage[], (tools ?? []).map((t) => t.name))) controller.enqueue(chunk);
          controller.close();
        },
      }),
    }),
  });
}
