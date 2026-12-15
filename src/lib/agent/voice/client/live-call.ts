import type { EndReason, CallEvent } from './call-state';
import { VoicePlayer, captureMic } from './audio';
import { addCaption, readLiveMessage, type Caption, type LiveEvent } from './live-messages';
import { MIC_RATE } from './pcm';

const CONNECT_TIMEOUT_MS = 12_000;

export interface CallHooks {
  onEvent: (event: CallEvent) => void;
  onCaption: (caption: Caption) => void;
  onToolResult: (name: string, output: unknown) => void;
  onDeadline: (deadline: number) => void;
}

/** What the call screen drives. Implemented by the Live call and by the browser speech fallback. */
export interface VoiceCallControl {
  start: () => void;
  stop: () => void;
  setMuted: (muted: boolean) => void;
}

interface TokenResponse {
  token: string;
  wsUrl: string;
  model: string;
  session: string;
  callSeconds: number;
}

class CallFailure extends Error {
  constructor(readonly reason: EndReason) {
    super(reason);
  }
}

/** One Gemini Live call. Audio goes straight from the browser to Google; only tool calls reach this site. */
export class LiveCall implements VoiceCallControl {
  private ws: WebSocket | null = null;
  private stream: MediaStream | null = null;
  private readonly player: VoicePlayer;
  private stopMic: (() => void) | null = null;
  private timers: number[] = [];
  private session = '';
  private ready = false;
  private over = false;
  private muted = false;
  private caption: Caption | null = null;
  private newTurn = true;
  private readonly cancelled = new Set<string>();

  constructor(
    private readonly ctx: AudioContext,
    private readonly hooks: CallHooks,
  ) {
    this.player = new VoicePlayer(ctx, () => hooks.onEvent({ type: 'agent_quiet' }));
  }

  start(): void {
    this.connect().catch((error: unknown) => {
      this.finish(error instanceof CallFailure ? error.reason : 'unavailable');
    });
  }

  stop(): void {
    this.finish('hangup');
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    // Disabled tracks send silence, which keeps the session alive and ends the visitor's turn.
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
  }

  /** Text typed on screen during the call, for example the booking form. */
  sendText(text: string): void {
    this.player.stop();
    this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true } });
  }

  private async connect(): Promise<void> {
    // The permission prompt comes first: waiting on it must not use up a call or its three minutes.
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (error) {
      throw new CallFailure((error as Error)?.name === 'NotFoundError' ? 'no_mic' : 'mic_denied');
    }
    if (this.over) return stream.getTracks().forEach((t) => t.stop());
    this.stream = stream;
    this.setMuted(this.muted);

    const res = await fetch('/api/agent/voice/token', { method: 'POST' });
    if (res.status === 429) throw new CallFailure('busy');
    if (!res.ok) throw new CallFailure('unavailable');
    const grant = (await res.json()) as TokenResponse;
    if (this.over) return;

    this.session = grant.session;
    this.hooks.onDeadline(Date.now() + grant.callSeconds * 1000);
    this.timers.push(window.setTimeout(() => this.finish('time_limit'), grant.callSeconds * 1000));
    this.timers.push(window.setTimeout(() => !this.ready && this.finish('unavailable'), CONNECT_TIMEOUT_MS));

    const ws = new WebSocket(`${grant.wsUrl}?access_token=${encodeURIComponent(grant.token)}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    const decoder = new TextDecoder();
    // The real configuration is sealed in the token. The protocol still needs a setup message.
    ws.onopen = () => this.send({ setup: { model: grant.model } });
    ws.onmessage = (e: MessageEvent<string | ArrayBuffer>) => {
      const raw = typeof e.data === 'string' ? e.data : decoder.decode(e.data);
      for (const event of readLiveMessage(raw)) this.handle(event);
    };
    ws.onclose = () => this.finish(this.ready ? 'dropped' : 'unavailable');
  }

  private handle(event: LiveEvent): void {
    if (this.over) return;
    switch (event.type) {
      case 'ready':
        void this.onReady();
        break;
      case 'audio':
        this.player.play(event.data);
        this.hooks.onEvent({ type: 'agent_audio' });
        break;
      case 'caption':
        this.caption = addCaption(this.caption, event, this.newTurn);
        this.newTurn = false;
        this.hooks.onCaption(this.caption);
        break;
      case 'interrupted':
        this.player.stop();
        this.newTurn = true;
        this.hooks.onEvent({ type: 'agent_quiet' });
        break;
      case 'turn_complete':
        this.newTurn = true;
        break;
      case 'tool':
        void this.runTool(event);
        break;
      case 'tool_cancelled':
        event.ids.forEach((id) => this.cancelled.add(id));
        break;
    }
  }

  private async onReady(): Promise<void> {
    if (this.ready || !this.stream) return;
    this.ready = true;
    this.hooks.onEvent({ type: 'connected' });
    this.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'The visitor joined the call. Greet them.' }] }], turnComplete: true } });
    try {
      const stopMic = await captureMic(this.ctx, this.stream, (data) =>
        this.send({ realtimeInput: { audio: { data, mimeType: `audio/pcm;rate=${MIC_RATE}` } } }),
      );
      if (this.over) stopMic();
      else this.stopMic = stopMic;
    } catch {
      this.finish('dropped');
    }
  }

  private async runTool({ id, name, args }: Extract<LiveEvent, { type: 'tool' }>): Promise<void> {
    this.hooks.onEvent({ type: 'tool_start' });
    let output: unknown = { status: 'error', code: 'unavailable' };
    try {
      const res = await fetch('/api/agent/voice/tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: this.session, name, args }),
      });
      if (res.ok) output = ((await res.json()) as { result: unknown }).result;
    } catch {
      // Keep the error output: the agent tells the visitor.
    }
    // A cancelled or finished call may still have sent a request, so the screen always shows the result.
    this.hooks.onToolResult(name, output);
    this.hooks.onEvent({ type: 'tool_done' });
    if (!this.cancelled.has(id)) this.send({ toolResponse: { functionResponses: [{ id, name, response: output }] } });
  }

  private send(message: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  private finish(reason: EndReason): void {
    if (this.over) return;
    this.over = true;
    this.timers.forEach((t) => window.clearTimeout(t));
    this.player.stop();
    this.stopMic?.();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ws?.close();
    this.hooks.onEvent({ type: 'end', reason });
  }
}
