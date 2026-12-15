import { describe, expect, it } from 'vitest';
import {
  END_NOTICE,
  INITIAL_CALL_STATE,
  chooseMode,
  formatCountdown,
  nextCallState,
  secondsLeft,
  shouldFallBack,
  type CallEvent,
  type CallState,
} from '@/lib/agent/voice/client/call-state';
import { addCaption, readLiveMessage } from '@/lib/agent/voice/client/live-messages';
import { Downsampler, base64ToFloat, pcmToBase64 } from '@/lib/agent/voice/client/pcm';

const run = (...events: CallEvent[]): CallState => events.reduce(nextCallState, INITIAL_CALL_STATE);

describe('call states', () => {
  it('goes connecting, listening, speaking, listening', () => {
    expect(run().phase).toBe('connecting');
    expect(run({ type: 'agent_audio' }).phase).toBe('connecting');
    expect(run({ type: 'connected' }).phase).toBe('listening');
    expect(run({ type: 'connected' }, { type: 'agent_audio' }).phase).toBe('speaking');
    expect(run({ type: 'connected' }, { type: 'agent_audio' }, { type: 'agent_quiet' }).phase).toBe('listening');
  });

  it('shows a running tool until it is done or the agent speaks', () => {
    expect(run({ type: 'connected' }, { type: 'tool_start' }, { type: 'agent_quiet' }).phase).toBe('working');
    expect(run({ type: 'connected' }, { type: 'tool_start' }, { type: 'tool_done' }).phase).toBe('listening');
    expect(run({ type: 'connected' }, { type: 'tool_start' }, { type: 'agent_audio' }, { type: 'tool_done' }).phase).toBe('speaking');
  });

  it('ends once and keeps the first reason', () => {
    expect(run({ type: 'end', reason: 'busy' }, { type: 'connected' }, { type: 'end', reason: 'hangup' })).toEqual({ phase: 'ended', reason: 'busy' });
  });

  it('explains every ending but a hang-up', () => {
    expect(END_NOTICE.busy).toBe('The voice line is busy. Use the text chat.');
    for (const [reason, text] of Object.entries(END_NOTICE)) {
      if (reason === 'hangup') expect(text).toBeNull();
      else expect(text).toMatch(/text chat/);
    }
  });
});

describe('countdown', () => {
  it('counts down to zero and never below', () => {
    expect(secondsLeft(180_000, 0)).toBe(180);
    expect(secondsLeft(180_000, 1)).toBe(180);
    expect(secondsLeft(180_000, 179_001)).toBe(1);
    expect(secondsLeft(180_000, 500_000)).toBe(0);
    expect([180, 65, 9, 0].map(formatCountdown)).toEqual(['3:00', '1:05', '0:09', '0:00']);
  });
});

describe('fallback choice', () => {
  const both = { live: true, browser: true };
  it('prefers Live, then browser speech, then hides the button', () => {
    expect(chooseMode(both)).toBe('live');
    expect(chooseMode({ live: false, browser: true })).toBe('browser');
    expect(chooseMode({ live: false, browser: false })).toBeNull();
  });

  it('falls back only when Live could not start and browser speech exists', () => {
    expect(shouldFallBack('live', 'unavailable', both)).toBe(true);
    expect(shouldFallBack('live', 'unavailable', { live: true, browser: false })).toBe(false);
    expect(shouldFallBack('browser', 'unavailable', both)).toBe(false);
    for (const reason of ['busy', 'mic_denied', 'no_mic', 'dropped', 'time_limit', 'hangup'] as const) {
      expect(shouldFallBack('live', reason, both)).toBe(false);
    }
  });
});

describe('Live messages', () => {
  const read = (m: unknown) => readLiveMessage(JSON.stringify(m));

  it('reads setup, audio, captions, barge-in and turn end', () => {
    expect(read({ setupComplete: {} })).toEqual([{ type: 'ready' }]);
    expect(
      read({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } }] }, outputTranscription: { text: 'Hi' } } }),
    ).toEqual([{ type: 'audio', data: 'AAA=' }, { type: 'caption', who: 'agent', text: 'Hi' }]);
    expect(read({ serverContent: { inputTranscription: { text: 'hello' } } })).toEqual([{ type: 'caption', who: 'you', text: 'hello' }]);
    expect(read({ serverContent: { interrupted: true } })).toEqual([{ type: 'interrupted' }]);
    expect(read({ serverContent: { turnComplete: true } })).toEqual([{ type: 'turn_complete' }]);
  });

  it('reads tool calls and cancellations', () => {
    expect(read({ toolCall: { functionCalls: [{ id: '1', name: 'get_free_slots' }, { name: 'no id' }] } })).toEqual([
      { type: 'tool', id: '1', name: 'get_free_slots', args: {} },
    ]);
    expect(read({ toolCallCancellation: { ids: ['1'] } })).toEqual([{ type: 'tool_cancelled', ids: ['1'] }]);
  });

  it('ignores anything else', () => {
    expect(readLiveMessage('not json')).toEqual([]);
    expect(readLiveMessage('null')).toEqual([]);
    expect(read({ usageMetadata: {}, goAway: { timeLeft: '5s' } })).toEqual([]);
  });

  it('joins caption pieces within one turn of one speaker', () => {
    const a = addCaption(null, { who: 'agent', text: ' Hi' }, true);
    const b = addCaption(a, { who: 'agent', text: ' there' }, false);
    expect(b).toEqual({ who: 'agent', text: 'Hi there' });
    expect(addCaption(b, { who: 'agent', text: 'Next' }, true).text).toBe('Next');
    expect(addCaption(b, { who: 'you', text: 'Yes' }, false)).toEqual({ who: 'you', text: 'Yes' });
  });
});

describe('PCM', () => {
  it.each([48_000, 44_100, 16_000, 8_000])('turns one second at %i Hz into one second at 16 kHz, whatever the block size', (rate) => {
    const down = new Downsampler(rate);
    let total = 0;
    for (let sent = 0; sent < rate; ) {
      const n = Math.min(2048, rate - sent);
      total += down.push(new Float32Array(n).fill(0.5)).length;
      sent += n;
    }
    expect(Math.abs(total - 16_000)).toBeLessThanOrEqual(2);
  });

  it('keeps level, clips peaks and survives base64', () => {
    const pcm = new Downsampler(48_000).push(Float32Array.from([0.5, 0.5, 0.5, 2, 2, 2, -2, -2, -2]));
    expect([...pcm]).toEqual([16384, 32767, -32768]);
    const back = base64ToFloat(pcmToBase64(pcm));
    expect(back[0]).toBeCloseTo(0.5, 3);
    expect(back[2]).toBe(-1);
  });
});
