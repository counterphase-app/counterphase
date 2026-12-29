/** Runs beside the page and hands over the sound of the microphone in pieces of a tenth of a second. */
class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.piece = new Float32Array(Math.round(sampleRate / 10));
    this.filled = 0;
    this.port.onmessage = () => {
      this.hand();
      this.port.postMessage({ isLast: true });
    };
  }

  hand() {
    if (this.filled) this.port.postMessage({ samples: this.piece.slice(0, this.filled) });
    this.filled = 0;
  }

  process([channels]) {
    const samples = channels?.[0];
    if (!samples) return true;
    for (const value of samples) {
      this.piece[this.filled] = value;
      this.filled += 1;
      if (this.filled === this.piece.length) this.hand();
    }
    return true;
  }
}

registerProcessor('counterphase-recorder', Recorder);
