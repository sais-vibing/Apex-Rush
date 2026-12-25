export interface Runner {
  readonly id: number;
  /** Unwrapped metres since the start line. */
  readonly progress: number;
  /** Total race time once finished, otherwise Infinity. */
  readonly finishTime: number;
}

const isAhead = (a: Runner, b: Runner): boolean => {
  if (a.finishTime !== b.finishTime) return a.finishTime < b.finishTime;
  if (a.progress !== b.progress) return a.progress > b.progress;
  return a.id < b.id;
};

/** 1-based race position. Allocation free, so it can run every frame. */
export const positionOf = (runner: Runner, all: Iterable<Runner>): number => {
  let position = 1;
  for (const other of all) if (other !== runner && isAhead(other, runner)) position++;
  return position;
};
