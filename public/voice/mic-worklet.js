// Forwards raw microphone samples to the page in blocks of about 2048 samples.
class MicCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(2048);
    this.used = 0;
  }
  process(inputs) {
    const input = inputs[0][0];
    if (input) {
      for (let i = 0; i < input.length; i++) {
        this.block[this.used++] = input[i];
        if (this.used === this.block.length) {
          this.port.postMessage(this.block.slice());
          this.used = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('mic-capture', MicCapture);
