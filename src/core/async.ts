/** Fails when `work` takes longer than `ms`. A download that hangs would otherwise keep the player waiting for good. */
export const inTime = <T>(work: Promise<T>, ms: number): Promise<T> =>
  new Promise((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`Gave up after ${ms / 1000} s`)), ms);
    work.then(done, fail).finally(() => clearTimeout(timer));
  });
