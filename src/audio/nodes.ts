/** Glides an AudioParam towards a target. Skips calls that wouldn't be heard, and anything that isn't a number (which would throw). */
export class Glide {
  private last: number;

  constructor(private readonly param: AudioParam, private readonly ctx: BaseAudioContext, private readonly time: number, start = 0) {
    this.last = param.value = start;
  }

  to(value: number): void {
    if (value === this.last || !Number.isFinite(value)) return;
    if (value !== 0 && Math.abs(value - this.last) < Math.abs(this.last) * 0.004) return;
    this.last = value;
    this.param.setTargetAtTime(value, this.ctx.currentTime, this.time);
  }
}

export const gain = (ctx: BaseAudioContext, to: AudioNode, value = 1): GainNode => {
  const node = ctx.createGain();
  node.gain.value = value;
  node.connect(to);
  return node;
};

export const filter = (ctx: BaseAudioContext, to: AudioNode, type: BiquadFilterType, frequency: number, q = 0.7): BiquadFilterNode => {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  node.connect(to);
  return node;
};

export const buffer = (ctx: BaseAudioContext, data: Float32Array<ArrayBuffer>, rate: number): AudioBuffer => {
  const b = ctx.createBuffer(1, data.length, rate);
  b.copyToChannel(data, 0);
  return b;
};
