import type { BufferGeometry } from 'three';
import { expect, it } from 'vitest';
import { createBodyGeometry, createCabinGeometry } from '@/vehicle/carBody';

const parts: Record<string, BufferGeometry> = { ...createBodyGeometry(), cabin: createCabinGeometry() };

it.each(Object.entries(parts))('%s has finite vertices and normals', (_, g) => {
  for (const name of ['position', 'normal']) expect(Array.from(g.getAttribute(name).array).every(Number.isFinite)).toBe(true);
});

it.each(['hood', 'rear', 'cabin'])('%s faces outwards on top', (name) => {
  const g = parts[name]!;
  const position = g.getAttribute('position');
  const normal = g.getAttribute('normal');
  const index = g.getIndex()!.array;
  const top = [...new Set(index)].filter((i) => Math.abs(position.getX(i)) < 0.01);
  expect(top.length).toBeGreaterThan(10);
  expect(top.every((i) => normal.getY(i) > 0)).toBe(true);
});
