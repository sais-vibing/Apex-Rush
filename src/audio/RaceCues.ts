import type { Phase } from '@/race/phase';

export type Cue = 'count' | 'go' | 'lap' | 'finish';

/** Notices the moments of a race that have a sound. */
export class RaceCues {
  private label = '';
  private laps = 0;

  /** Call whenever the car is put on the grid, or a second start would think it had already counted. */
  reset(): void {
    this.label = '';
    this.laps = 0;
  }

  /** `label` is the text of the start lights, `completed` the player's finished laps. */
  update(label: string, completed: number, phase: Phase): Cue | null {
    const lapped = completed > this.laps;
    this.laps = completed; // may also fall back to 0, which is a new start and not a lap
    if (label !== this.label) {
      this.label = label;
      if (label === 'GO') return 'go';
      if (/^\d$/.test(label)) return 'count';
    }
    // A race the server closed also ends in `finished`, but without a last lap: no fanfare for that.
    return lapped ? (phase === 'finished' ? 'finish' : 'lap') : null;
  }
}
