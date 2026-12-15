// Reads one Live API server message into the few events the call needs.

export type LiveEvent =
  | { type: 'ready' }
  | { type: 'audio'; data: string }
  | { type: 'caption'; who: 'agent' | 'you'; text: string }
  | { type: 'interrupted' }
  | { type: 'turn_complete' }
  | { type: 'tool'; id: string; name: string; args: Record<string, unknown> }
  | { type: 'tool_cancelled'; ids: string[] };

interface ServerMessage {
  setupComplete?: unknown;
  serverContent?: {
    interrupted?: boolean;
    turnComplete?: boolean;
    modelTurn?: { parts?: Array<{ inlineData?: { data?: unknown; mimeType?: unknown } }> };
    inputTranscription?: { text?: unknown };
    outputTranscription?: { text?: unknown };
  };
  toolCall?: { functionCalls?: Array<{ id?: unknown; name?: unknown; args?: unknown }> };
  toolCallCancellation?: { ids?: unknown };
}

export function readLiveMessage(raw: string): LiveEvent[] {
  let msg: ServerMessage;
  try {
    msg = JSON.parse(raw) as ServerMessage;
  } catch {
    return [];
  }
  if (!msg || typeof msg !== 'object') return [];
  const events: LiveEvent[] = [];
  if (msg.setupComplete) events.push({ type: 'ready' });

  const content = msg.serverContent;
  if (content) {
    if (content.interrupted) events.push({ type: 'interrupted' });
    const heard = content.inputTranscription?.text;
    if (typeof heard === 'string' && heard) events.push({ type: 'caption', who: 'you', text: heard });
    for (const part of content.modelTurn?.parts ?? []) {
      if (typeof part.inlineData?.data === 'string') events.push({ type: 'audio', data: part.inlineData.data });
    }
    const said = content.outputTranscription?.text;
    if (typeof said === 'string' && said) events.push({ type: 'caption', who: 'agent', text: said });
    if (content.turnComplete) events.push({ type: 'turn_complete' });
  }
  for (const call of msg.toolCall?.functionCalls ?? []) {
    if (typeof call.id === 'string' && typeof call.name === 'string') {
      events.push({ type: 'tool', id: call.id, name: call.name, args: (call.args ?? {}) as Record<string, unknown> });
    }
  }
  const cancelled = msg.toolCallCancellation?.ids;
  if (Array.isArray(cancelled)) events.push({ type: 'tool_cancelled', ids: cancelled.map(String) });
  return events;
}

export interface Caption {
  who: 'agent' | 'you';
  text: string;
}

const MAX_CAPTION = 600;

/** Transcripts arrive in pieces. Pieces from one speaker join until that turn is over. */
export function addCaption(current: Caption | null, piece: Caption, newTurn: boolean): Caption {
  if (!current || newTurn || current.who !== piece.who) return { who: piece.who, text: piece.text.trimStart() };
  return { who: piece.who, text: (current.text + piece.text).slice(-MAX_CAPTION) };
}
