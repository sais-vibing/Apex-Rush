/** Where the player is in the app. Pausing is an overlay on top, not a phase. */
export type Phase = 'menu' | 'lobby' | 'countdown' | 'racing' | 'finished';

const ALLOWED: Record<Phase, readonly Phase[]> = {
  menu: ['lobby', 'countdown'], // countdown straight from the menu is solo practice
  lobby: ['menu', 'countdown'],
  countdown: ['menu', 'lobby', 'racing'],
  racing: ['menu', 'lobby', 'finished'],
  finished: ['menu', 'lobby', 'countdown'], // the host may start again while results are open
};

export const canEnter = (from: Phase, to: Phase): boolean => ALLOWED[from].includes(to);

/** The car is on the track and the driving HUD is up. */
export const isDriving = (phase: Phase): boolean => phase === 'countdown' || phase === 'racing';
