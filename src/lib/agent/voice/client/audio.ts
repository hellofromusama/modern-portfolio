import { Downsampler, VOICE_RATE, base64ToFloat, pcmToBase64 } from './pcm';

const JITTER_SECONDS = 0.12;
const QUIET_MS = 250;

/** Plays 24 kHz PCM chunks back to back. A short lead absorbs network jitter. */
export class VoicePlayer {
  private nextAt = 0;
  private readonly playing = new Set<AudioBufferSourceNode>();
  private quietTimer: number | undefined;

  constructor(
    private readonly ctx: AudioContext,
    private readonly onQuiet: () => void,
  ) {}

  play(base64: string): void {
    const samples = base64ToFloat(base64);
    if (samples.length === 0) return;
    window.clearTimeout(this.quietTimer);
    const buffer = this.ctx.createBuffer(1, samples.length, VOICE_RATE);
    buffer.copyToChannel(samples, 0);
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    if (this.nextAt < this.ctx.currentTime) this.nextAt = this.ctx.currentTime + JITTER_SECONDS;
    source.start(this.nextAt);
    this.nextAt += buffer.duration;
    this.playing.add(source);
    source.onended = () => {
      this.playing.delete(source);
      if (this.playing.size === 0) this.quietTimer = window.setTimeout(this.onQuiet, QUIET_MS);
    };
  }

  /** Barge-in or hang-up: drop everything that is queued. */
  stop(): void {
    window.clearTimeout(this.quietTimer);
    for (const source of this.playing) {
      source.onended = null;
      source.stop();
    }
    this.playing.clear();
    this.nextAt = 0;
  }
}

/** Sends microphone audio as base64 16 kHz PCM. Returns a function that stops the capture. */
export async function captureMic(
  ctx: AudioContext,
  stream: MediaStream,
  onChunk: (base64: string) => void,
): Promise<() => void> {
  const source = ctx.createMediaStreamSource(stream);
  const down = new Downsampler(ctx.sampleRate);
  const handle = (block: Float32Array) => onChunk(pcmToBase64(down.push(block)));

  // Both node types must be connected to run. The zero gain keeps the mic out of the speakers.
  const silent = ctx.createGain();
  silent.gain.value = 0;
  silent.connect(ctx.destination);

  let node: AudioNode;
  if (ctx.audioWorklet) {
    await ctx.audioWorklet.addModule('/voice/mic-worklet.js');
    const worklet = new AudioWorkletNode(ctx, 'mic-capture');
    worklet.port.onmessage = (e: MessageEvent<Float32Array>) => handle(e.data);
    node = worklet;
  } else {
    const processor = ctx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (e) => handle(e.inputBuffer.getChannelData(0).slice());
    node = processor;
  }
  source.connect(node);
  node.connect(silent);
  return () => {
    source.disconnect();
    node.disconnect();
    silent.disconnect();
  };
}
