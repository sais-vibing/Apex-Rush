/** Text for the start lights. `remaining` is milliseconds until GO, negative afterwards. */
export const countdownLabel = (remaining: number): string => {
  if (remaining > 3000) return 'Get ready';
  if (remaining > 0) return String(Math.ceil(remaining / 1000));
  return remaining > -900 ? 'GO' : '';
};
