import { MockLanguageModelV4 } from 'ai/test';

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
  text?: string;
  output?: { type: string; value?: unknown };
}
interface PromptMessage {
  role: string;
  content: string | PromptPart[];
}

function plan(prompt: PromptMessage[]): Chunk[] {
  const last = prompt[prompt.length - 1];
  if (last?.role === 'tool' && Array.isArray(last.content)) {
    const part = last.content.find((p) => p.type === 'tool-result');
    const raw = part?.output?.value;
    const value = (typeof raw === 'string' ? safeJson(raw) : raw) as
      | { status?: string; slots?: Array<{ label: string }>; code?: string }
      | undefined;
    if (value?.status === 'ok') {
      const list = (value.slots ?? []).slice(0, 5).map((s) => s.label).join('; ');
      return textChunks(`Here are some free slots (Perth time): ${list || 'none in the next 14 days'}.`);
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
  if (book) {
    return toolChunks('request_booking', {
      visitor_name: book[1].trim(),
      visitor_email: book[2].trim(),
      topic: book[3].trim(),
      slot_start: book[4].trim(),
    });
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
    doStream: async ({ prompt }) => ({
      stream: new ReadableStream({
        start(controller) {
          for (const chunk of plan(prompt as unknown as PromptMessage[])) controller.enqueue(chunk);
          controller.close();
        },
      }),
    }),
  });
}
