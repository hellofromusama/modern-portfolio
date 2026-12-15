// Pure call logic: no browser APIs, so it is unit tested directly.

export type EndReason = 'hangup' | 'time_limit' | 'busy' | 'mic_denied' | 'no_mic' | 'unavailable' | 'dropped';

export type CallState =
  | { phase: 'connecting' }
  | { phase: 'listening' }
  | { phase: 'speaking' }
  | { phase: 'working' }
  | { phase: 'ended'; reason: EndReason };

export type CallEvent =
  | { type: 'connected' }
  | { type: 'agent_audio' }
  | { type: 'agent_quiet' }
  | { type: 'tool_start' }
  | { type: 'tool_done' }
  | { type: 'end'; reason: EndReason };

export const INITIAL_CALL_STATE: CallState = { phase: 'connecting' };

export function nextCallState(state: CallState, event: CallEvent): CallState {
  if (state.phase === 'ended') return state;
  if (event.type === 'end') return { phase: 'ended', reason: event.reason };
  if (state.phase === 'connecting') return event.type === 'connected' ? { phase: 'listening' } : state;
  switch (event.type) {
    case 'agent_audio':
      return { phase: 'speaking' };
    case 'agent_quiet':
      return state.phase === 'speaking' ? { phase: 'listening' } : state;
    case 'tool_start':
      return { phase: 'working' };
    case 'tool_done':
      return state.phase === 'working' ? { phase: 'listening' } : state;
    default:
      return state;
  }
}

export const PHASE_TEXT: Record<Exclude<CallState['phase'], 'ended'>, string> = {
  connecting: 'Connecting',
  listening: 'Listening',
  speaking: 'Speaking',
  working: 'One moment',
};

/** Shown in the text chat after the call screen closes. Null means nothing to explain. */
export const END_NOTICE: Record<EndReason, string | null> = {
  hangup: null,
  time_limit: 'The call reached its 3 minute limit. You can carry on in the text chat.',
  busy: 'The voice line is busy. Use the text chat.',
  mic_denied: 'The microphone is blocked for this site. Allow it in your browser settings, or use the text chat.',
  no_mic: 'No microphone was found. Use the text chat.',
  unavailable: 'The voice line is not available right now. Use the text chat.',
  dropped: 'The call dropped. You can carry on in the text chat.',
};

export function secondsLeft(deadline: number, now: number): number {
  return Math.max(0, Math.ceil((deadline - now) / 1000));
}

export function formatCountdown(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export interface VoiceSupport {
  /** Microphone capture, Web Audio and WebSocket. */
  live: boolean;
  /** SpeechRecognition and speechSynthesis. */
  browser: boolean;
}

export type CallMode = 'live' | 'browser';

/** The first mode to try. Null hides the Call button. */
export function chooseMode(support: VoiceSupport): CallMode | null {
  if (support.live) return 'live';
  return support.browser ? 'browser' : null;
}

/** Browser speech is tried only when the Live service could not start the call. */
export function shouldFallBack(mode: CallMode, reason: EndReason, support: VoiceSupport): boolean {
  return mode === 'live' && reason === 'unavailable' && support.browser;
}
