import { Matrix4, PerspectiveCamera, Scene, ShaderChunk, Vector3, Vector4, type Texture, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { QUALITY, TRACK } from '@/core/config';
import { mirrorCamera, PuddleReflection } from '@/render/PuddleReflection';
import { RearView } from '@/render/RearView';
import '@/render/shaders';
import { MAX_LIFT, stackBoxes, type Box } from '@/ui/stacking';
import { VehicleState } from '@/vehicle/types';
import { PATCHES, patchBounds, patchGeometry, PUDDLE_REACH, PuddleSight } from '@/world/Puddles';
import { path } from './helpers';

const SIZE = { width: 64, height: 32 };

/** Counts the pictures drawn. */
const fakeRenderer = () => {
  const calls = { renders: 0 };
  const renderer = {
    shadowMap: { autoUpdate: true }, getRenderTarget: () => null, setRenderTarget: () => {}, clear: () => {},
    render: () => { calls.renders++; },
  } as unknown as WebGLRenderer;
  return { calls, renderer };
};

const eyeAt = (s: number, turn = 0): PerspectiveCamera => {
  const eye = new PerspectiveCamera(60, 1.6, 0.1, 1000);
  const i = Math.round((s / path.length) * path.count);
  path.at(i, 0, 2.4, eye.position);
  const yaw = path.yawAt(i) + turn;
  eye.lookAt(eye.position.x + Math.sin(yaw) * 10, 1.6, eye.position.z + Math.cos(yaw) * 10);
  eye.updateProjectionMatrix();
  eye.updateMatrixWorld();
  return eye;
};

describe('rear view', () => {
  it('draws every second frame in the cockpit and never in chase view', () => {
    const { calls, renderer } = fakeRenderer();
    const view = new RearView(SIZE, () => {});
    const scene = new Scene();
    for (let f = 1; f <= 60; f++) view.draw(renderer, scene, f);
    expect(calls.renders).toBe(0);
    view.setOn(true);
    for (let f = 1; f <= 60; f++) view.draw(renderer, scene, f);
    expect(calls.renders).toBe(30);
    view.setOn(false);
    for (let f = 1; f <= 60; f++) view.draw(renderer, scene, f);
    expect(calls.renders).toBe(30);
  });

  it('has a fresh picture on the first cockpit frame, whichever frame that is', () => {
    for (const f of [6, 7]) {
      const { renderer } = fakeRenderer();
      const view = new RearView(SIZE, () => {});
      view.setOn(true);
      expect(view.draw(renderer, new Scene(), f)).toBe(true);
    }
  });

  it('looks back along the road from behind the tail', () => {
    const view = new RearView(SIZE, () => {});
    const s = new VehicleState();
    s.position.set(10, 0, 20);
    view.setOn(true);
    view.follow(s);
    const camera = (view as unknown as { camera: PerspectiveCamera }).camera;
    expect(camera.getWorldDirection(new Vector3()).z).toBeLessThan(-0.99);
    expect(camera.position.z).toBeLessThan(18);
  });

  it('is off on low', () => {
    let shown: Texture | null | undefined;
    const { renderer } = fakeRenderer();
    const view = new RearView(QUALITY.low.mirror, (t) => { shown = t; });
    view.setOn(true);
    expect(shown).toBeNull();
    expect(view.draw(renderer, new Scene(), 1)).toBe(false);
  });
});

describe('puddles', () => {
  const bounds = patchBounds(path, PATCHES);
  const patch = PATCHES[0]!;

  it('are seen when ahead and near, and not when behind or far', () => {
    const only = new PuddleSight([bounds[0]!]);
    expect(only.any(eyeAt(patch.s - 40))).toBe(true);
    expect(only.any(eyeAt(patch.s - 40, Math.PI))).toBe(false);
    expect(only.any(eyeAt(patch.s - PUDDLE_REACH - 40))).toBe(false);
  });

  it('cost no reflection while none is in sight, and take turns with the rear view', () => {
    let inSight = false;
    const { calls, renderer } = fakeRenderer();
    const scene = new Scene();
    const reflection = new PuddleReflection(eyeAt(0), SIZE, new Matrix4(), () => inSight, () => {});
    const mirror = new RearView(SIZE, () => {});
    for (let f = 1; f <= 40; f++) reflection.draw(renderer, scene, f);
    expect(calls.renders).toBe(0);
    inSight = true;
    expect(reflection.draw(renderer, scene, 41)).toBe(true); // at once, not a stale picture
    mirror.setOn(true);
    mirror.draw(renderer, scene, 41);
    for (let f = 42; f <= 80; f++) expect(+reflection.draw(renderer, scene, f) + +mirror.draw(renderer, scene, f)).toBe(1);
  });

  it('reflect a point above the road where its mirror image is seen', () => {
    const eye = eyeAt(0);
    const matrix = new Matrix4();
    const { renderer } = fakeRenderer();
    new PuddleReflection(eye, SIZE, matrix, () => true, () => {}).draw(renderer, new Scene(), 2);
    const top = path.at(30, 3, 5, new Vector3());
    const mirror = new PerspectiveCamera(60, 1.6, 0.3, 240);
    mirrorCamera(eye, mirror);
    const drawnAt = top.clone().project(mirror); // where the tree top lands in the picture
    // The spot on the road where the line from the eye to the image under the road goes through.
    const image = top.clone().setY(-top.y);
    const spot = eye.position.clone().lerp(image, eye.position.y / (eye.position.y - image.y));
    const uv = new Vector4(spot.x, 0, spot.z, 1).applyMatrix4(matrix);
    expect(uv.x / uv.w).toBeCloseTo(drawnAt.x * 0.5 + 0.5, 4);
    expect(uv.y / uv.w).toBeCloseTo(drawnAt.y * 0.5 + 0.5, 4);
  });

  it('lie on the road inside the rails and face up', () => {
    const g = patchGeometry(path, PATCHES);
    const p = g.getAttribute('position');
    const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()];
    for (let i = 0; i < p.count; i++) {
      a.fromBufferAttribute(p, i);
      expect(Math.abs(path.nearest(a.x, a.z).lateral)).toBeLessThan(TRACK.railOffset - 0.2);
      expect(Math.abs(a.y)).toBeLessThan(0.05);
    }
    const index = g.getIndex()!;
    for (let t = 0; t < index.count; t += 3) {
      a.fromBufferAttribute(p, index.getX(t));
      b.fromBufferAttribute(p, index.getX(t + 1)).sub(a);
      c.fromBufferAttribute(p, index.getX(t + 2)).sub(a);
      expect(b.cross(c).y).toBeGreaterThan(0);
    }
  });

  it('are off on low and get smaller pictures on medium', () => {
    expect(QUALITY.low.puddles).toBeNull();
    expect(QUALITY.medium.puddles!.width).toBeLessThan(QUALITY.high.puddles!.width);
    expect(QUALITY.low.particles).toBeLessThan(QUALITY.medium.particles);
  });
});

it('patches three.js once, with every feature in place', () => {
  // `patch` throws on import when three.js changes a chunk. This guards the features themselves.
  expect(ShaderChunk.shadowmap_pars_fragment).toContain('float sunShadow()');
  expect(ShaderChunk.lights_fragment_begin).toContain('FOLIAGE');
  expect(ShaderChunk.opaque_fragment).toContain('RIM_LIGHT');
  expect(ShaderChunk.aomap_fragment).toContain('VERTEX_AO');
  expect(ShaderChunk.begin_vertex).toContain('SWAY');
  expect(ShaderChunk.begin_vertex).toContain('CROWD');
});

describe('name tag stacking', () => {
  const box = (x: number, y: number, w = 100, h = 30): Box => ({ x, y, w, h, lift: 0 });
  const overlaps = (a: Box, b: Box): boolean =>
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.min(a.y - a.lift, b.y - b.lift) > Math.max(a.y - a.lift - a.h, b.y - b.lift - b.h);

  it('leaves tags alone that are apart', () => {
    const boxes = [box(0, 100), box(200, 100), box(0, 200)];
    stackBoxes(boxes);
    expect(boxes.map((b) => b.lift)).toEqual([0, 0, 0]);
  });

  it('keeps the nearest in place and stacks the others clear of it', () => {
    const boxes = [box(0, 100), box(20, 98), box(-30, 101), box(60, 95)];
    stackBoxes(boxes);
    expect(boxes[0]!.lift).toBe(0);
    for (const b of boxes) expect(b.lift).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < 4; i++) for (let k = 0; k < i; k++) expect(overlaps(boxes[i]!, boxes[k]!)).toBe(false);
  });

  it('never leaves two visible tags on top of each other, wherever the cars are', () => {
    let seed = 7;
    const rand = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 300; round++) {
      const boxes = Array.from({ length: 8 }, () => box(rand() * 260, 300 + rand() * 60, 70 + rand() * 80, 18 + rand() * 14));
      stackBoxes(boxes);
      const seen = boxes.filter((b) => b.lift <= MAX_LIFT * b.h);
      expect(seen.length).toBeGreaterThan(2);
      seen.forEach((a, i) => seen.slice(0, i).forEach((b) => expect(overlaps(a, b)).toBe(false)));
    }
  });
});
