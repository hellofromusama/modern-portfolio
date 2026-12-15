import type { EndReason } from './call-state';
import type { CallHooks, VoiceCallControl } from './live-call';

// Fallback when Gemini Live cannot start: the browser's own speech services
// around the existing text agent. It listens, sends one chat message, and reads
// the reply aloud.

interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
}

type RecognitionClass = new () => Recognition;

export function getRecognition(): RecognitionClass | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

const CALL_SECONDS = 180;
const GREETING = "Hi, I am Usama's AI assistant. How can I help?";

export class BrowserCall implements VoiceCallControl {
  private recognition: Recognition | null = null;
  private muted = false;
  private over = false;
  /** True while a chat turn runs or a reply is read aloud: the microphone stays off. */
  private holding = true;
  private timer: number | undefined;

  constructor(
    private readonly hooks: CallHooks,
    private readonly onUtterance: (text: string) => void,
  ) {}

  start(): void {
    this.hooks.onDeadline(Date.now() + CALL_SECONDS * 1000);
    this.timer = window.setTimeout(() => this.finish('time_limit'), CALL_SECONDS * 1000);
    this.hooks.onEvent({ type: 'connected' });
    this.say(GREETING);
  }

  stop(): void {
    this.finish('hangup');
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.recognition?.abort();
    else this.listen();
  }

  /** A chat turn started, from speech or from a tap on the screen. */
  hold(): void {
    this.holding = true;
    this.recognition?.abort();
    window.speechSynthesis.cancel();
    this.hooks.onEvent({ type: 'tool_start' });
  }

  say(text: string): void {
    if (this.over) return;
    this.holding = true;
    this.recognition?.abort();
    const speech = new SpeechSynthesisUtterance(text);
    speech.lang = 'en-AU';
    const done = () => {
      if (this.over || window.speechSynthesis.speaking) return;
      this.holding = false;
      this.hooks.onEvent({ type: 'agent_quiet' });
      this.listen();
    };
    speech.onend = done;
    speech.onerror = done;
    this.hooks.onCaption({ who: 'agent', text });
    this.hooks.onEvent({ type: 'agent_audio' });
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(speech);
  }

  private listen(): void {
    const Recogniser = getRecognition();
    if (!Recogniser || this.over || this.muted || this.holding || this.recognition) return;
    const recognition = new Recogniser();
    this.recognition = recognition;
    recognition.lang = 'en-AU';
    recognition.interimResults = true;
    let final = '';
    recognition.onresult = (e) => {
      const result = e.results[e.results.length - 1];
      const text = result[0].transcript.trim();
      if (text) this.hooks.onCaption({ who: 'you', text });
      if (result.isFinal) final = text;
    };
    recognition.onerror = (e) => {
      if (e.error === 'not-allowed') this.finish('mic_denied');
      else if (e.error === 'audio-capture') this.finish('no_mic');
      else if (e.error === 'service-not-allowed' || e.error === 'network') this.finish('unavailable');
    };
    // The browser stops after each phrase or a silence, so start again until a phrase arrives.
    recognition.onend = () => {
      this.recognition = null;
      if (this.over) return;
      if (final && !this.holding && !this.muted) this.onUtterance(final);
      else window.setTimeout(() => this.listen(), 200);
    };
    recognition.start();
  }

  private finish(reason: EndReason): void {
    if (this.over) return;
    this.over = true;
    window.clearTimeout(this.timer);
    this.recognition?.abort();
    window.speechSynthesis.cancel();
    this.hooks.onEvent({ type: 'end', reason });
  }
}
