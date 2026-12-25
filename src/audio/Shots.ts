import { BAKE_RATE, bakeShot, type Shot } from './synth';
import { buffer, gain } from './nodes';

const CHANNELS = 8;

/**
 * One-off sounds. Web Audio sources play once and are then thrown away, so only the source is made per sound:
 * it plays through one of a fixed set of channels, and starting a ninth cuts off the oldest.
 */
export class Shots {
  private readonly channels: { gain: GainNode; source: AudioBufferSourceNode | null }[];
  private readonly baked = new Map<Shot, AudioBuffer>();
  private next = 0;

  constructor(private readonly ctx: BaseAudioContext, out: AudioNode) {
    this.channels = Array.from({ length: CHANNELS }, () => ({ gain: gain(ctx, out), source: null }));
    for (const shot of ['pop', 'thud', 'crunch', 'count', 'go', 'lap', 'finish'] as const) this.baked.set(shot, buffer(ctx, bakeShot(shot), BAKE_RATE));
  }

  get playing(): number {
    return this.channels.filter((c) => c.source !== null).length;
  }

  play(shot: Shot, level = 1, pitch = 1): void {
    const { ctx } = this;
    const channel = this.channels[this.next]!;
    this.next = (this.next + 1) % CHANNELS;
    this.free(channel);
    const source = ctx.createBufferSource();
    source.buffer = this.baked.get(shot)!;
    source.playbackRate.value = pitch;
    source.connect(channel.gain);
    source.onended = () => {
      if (channel.source === source) this.free(channel);
    };
    channel.source = source;
    channel.gain.gain.setValueAtTime(level, ctx.currentTime);
    source.start();
  }

  /** Silence now. */
  stop(): void {
    for (const c of this.channels) this.free(c);
  }

  private free(channel: Shots['channels'][number]): void {
    const { source } = channel;
    if (!source) return;
    channel.source = null;
    source.onended = null;
    source.stop();
    source.disconnect();
  }
}
