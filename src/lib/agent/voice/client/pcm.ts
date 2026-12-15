// PCM helpers for the Live API: 16 kHz mono Int16 up, 24 kHz mono Int16 down.

export const MIC_RATE = 16_000;
export const VOICE_RATE = 24_000;

/** Streaming resampler. Averages the input samples behind each output sample and keeps the remainder between blocks. */
export class Downsampler {
  private rest = new Float32Array(0);
  private offset = 0;
  private readonly ratio: number;

  constructor(fromRate: number, toRate = MIC_RATE) {
    // A device slower than 16 kHz repeats samples instead.
    this.ratio = fromRate / toRate;
  }

  push(block: Float32Array): Int16Array {
    const input = new Float32Array(this.rest.length + block.length);
    input.set(this.rest);
    input.set(block, this.rest.length);

    const out: number[] = [];
    let pos = this.offset;
    while (pos + this.ratio <= input.length) {
      const from = Math.floor(pos);
      const to = Math.max(from + 1, Math.floor(pos + this.ratio));
      let sum = 0;
      for (let i = from; i < to; i++) sum += input[i];
      const v = Math.max(-1, Math.min(1, sum / (to - from)));
      out.push(Math.round(v < 0 ? v * 0x8000 : v * 0x7fff));
      pos += this.ratio;
    }
    const used = Math.floor(pos);
    this.rest = input.slice(used);
    this.offset = pos - used;
    return Int16Array.from(out);
  }
}

export function pcmToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2);
  const view = new DataView(bytes.buffer);
  pcm.forEach((v, i) => view.setInt16(i * 2, v, true));
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x2000) text += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(text);
}

export function base64ToFloat(data: string): Float32Array<ArrayBuffer> {
  const text = atob(data);
  const bytes = Uint8Array.from(text, (c) => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const out = new Float32Array(Math.floor(bytes.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * 2, true) / 0x8000;
  return out;
}
