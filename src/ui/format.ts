export const formatTime = (t: number | null): string => {
  if (t === null) return '--:--.---';
  const ms = Math.floor(t * 1000 + 1e-6);
  const pad = (v: number, n: number): string => String(v).padStart(n, '0');
  return `${pad(Math.floor(ms / 60000), 2)}:${pad(Math.floor(ms / 1000) % 60, 2)}.${pad(ms % 1000, 3)}`;
};

export const gearLabel = (gear: number): string => (gear < 0 ? 'R' : gear === 0 ? 'N' : String(gear));
