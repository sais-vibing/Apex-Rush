import {
  BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, DoubleSide, Group, InstancedMesh, Matrix4, Mesh,
  MeshStandardMaterial, Object3D, PlaneGeometry, Quaternion, RepeatWrapping, Vector2, Vector3,
} from 'three';
import { TRACK, type Quality } from '@/core/config';
import { LAYER } from '@/render/layers';
import type { TrackPath } from './TrackPath';
import { RAIL_BEAM, surfaceHeight, sweep, VERGE_PROFILE, type ProfilePoint } from './surface';
import { canvasTexture, createRoadMaps, ROAD_TILE_LENGTH } from './textures';

interface RibbonPoint extends ProfilePoint {
  u: number;
  alpha?: number;
}

/** The visible version of `sweep`: the same vertices, plus texture coordinates and edge fading. */
const ribbon = (path: TrackPath, profile: readonly RibbonPoint[], tileLength: number): BufferGeometry => {
  const { position, index } = sweep(path, profile);
  const cols = profile.length;
  const rows = path.count + 1;
  const repeats = Math.round(path.length / tileLength); // whole tiles, so the seam closes
  const uv = new Float32Array(rows * cols * 2);
  const color = new Float32Array(rows * cols * 4).fill(1);
  for (let i = 0; i < rows; i++) {
    profile.forEach((pt, c) => {
      const k = i * cols + c;
      uv[k * 2] = pt.u;
      uv[k * 2 + 1] = (i / path.count) * repeats;
      color[k * 4 + 3] = pt.alpha ?? 1;
    });
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  if (profile.some((pt) => pt.alpha !== undefined)) g.setAttribute('color', new BufferAttribute(color, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
};

export const createTrack = (path: TrackPath, quality: Quality): Group => {
  const group = new Group();
  group.name = 'track';
  const { roadHalfWidth: road, railOffset } = TRACK;

  const roadMesh = new Mesh(
    ribbon(path, [{ lateral: -road, y: 0, u: 0 }, { lateral: 0, y: 0, u: 0.5 }, { lateral: road, y: 0, u: 1 }], ROAD_TILE_LENGTH),
    new MeshStandardMaterial({ ...createRoadMaps(quality.roadTexture, quality.anisotropy), normalScale: new Vector2(0.9, 0.9) }),
  );
  roadMesh.receiveShadow = true;
  roadMesh.layers.set(LAYER.ground);
  group.add(roadMesh);

  // Dusty verge that fades into the grass instead of ending in a line.
  const verge = canvasTexture(256, 256, (g) => {
    const img = g.createImageData(256, 256);
    for (let i = 0; i < 65536; i++) {
      const v = 0.72 + Math.random() * 0.4;
      img.data.set([126 * v, 110 * v, 86 * v, 255], i * 4);
    }
    g.putImageData(img, 0, 0);
  }, quality.anisotropy);
  verge.wrapS = verge.wrapT = RepeatWrapping;
  const vergeMaterial = new MeshStandardMaterial({
    map: verge, roughness: 1, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1,
  });
  for (const side of [-1, 1]) {
    const fade = [0.95, 0.75, 0];
    const u = [0.3, 0.9, 2];
    const pts: RibbonPoint[] = [
      { lateral: side * (road - 0.12), y: 0.008, u: 0, alpha: 0 },
      ...VERGE_PROFILE.slice(1).map((p, i) => ({ lateral: side * p.lateral, y: surfaceHeight(p.lateral), u: u[i]!, alpha: fade[i]! })),
    ];
    const m = new Mesh(ribbon(path, side > 0 ? pts : pts.reverse(), 2), vergeMaterial);
    m.receiveShadow = true;
    m.renderOrder = 1;
    m.layers.set(LAYER.ground);
    group.add(m);
  }

  // Galvanised W-beam guard rail.
  const steel = new MeshStandardMaterial({ color: 0xa9adb0, metalness: 0.75, roughness: 0.42, side: DoubleSide });
  for (const side of [-1, 1]) {
    const rail = new Mesh(ribbon(path, RAIL_BEAM.map(({ inset, y }, i) => ({ lateral: side * (railOffset - inset), y, u: i })), 4), steel);
    rail.castShadow = rail.receiveShadow = true;
    group.add(rail);
  }

  const m = new Matrix4();
  const q = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const one = new Vector3(1, 1, 1);
  const p = new Vector3();
  const every = 3;
  const perSide = Math.floor(path.count / every);
  const posts = new InstancedMesh(new BoxGeometry(0.12, 0.9, 0.16), new MeshStandardMaterial({ color: 0x6d675e, roughness: 0.9 }), perSide * 2);
  for (let i = 0; i < perSide; i++) {
    q.setFromAxisAngle(up, path.yawAt(i * every));
    posts.setMatrixAt(i * 2, m.compose(path.at(i * every, railOffset + 0.1, 0.32, p), q, one));
    posts.setMatrixAt(i * 2 + 1, m.compose(path.at(i * every, -railOffset - 0.1, 0.32, p), q, one));
  }
  posts.castShadow = posts.receiveShadow = true;
  group.add(posts, ...createChevrons(path));
  return group;
};

/** Yellow chevron boards on the outside of every real corner. */
const createChevrons = (path: TrackPath): Object3D[] => {
  const slots: { i: number; bend: number }[] = [];
  for (let i = 0; i < path.count; i += 9) {
    const c = path.curvature[i]!;
    if (Math.abs(c) > 1 / 130) slots.push({ i, bend: Math.sign(c) });
  }
  const face = (flip: boolean) =>
    canvasTexture(128, 128, (g) => {
      g.fillStyle = '#e9a800';
      g.fillRect(0, 0, 128, 128);
      if (flip) g.setTransform(-1, 0, 0, 1, 128, 0);
      g.fillStyle = '#15140f';
      g.beginPath();
      [[26, 12], [62, 12], [104, 64], [62, 116], [26, 116], [68, 64]].forEach(([x, y], k) => (k ? g.lineTo(x!, y!) : g.moveTo(x!, y!)));
      g.fill();
    });
  const board = new PlaneGeometry(0.95, 0.95);
  const pole = new CylinderGeometry(0.035, 0.035, 1.9, 6);
  const dark = new MeshStandardMaterial({ color: 0x3b3d3f, roughness: 0.7, side: DoubleSide });
  const o = new Object3D();
  const poles = new InstancedMesh(pole, dark, slots.length);
  const back = new InstancedMesh(board, dark, slots.length);
  // The backs cast the shadow. A textured caster would give three's shared shadow material a second
  // variant, compiled whenever one happens to come first in the pass: in the middle of a race.
  back.castShadow = true;
  const out: Object3D[] = [poles, back];
  slots.forEach(({ i, bend }, k) => {
    // Bending right puts the outside of the corner on the left, and vice versa.
    path.at(i, -bend * (TRACK.railOffset + 0.7), 0.85, o.position);
    o.rotation.set(0, path.yawAt(i) + Math.PI + bend * 0.35, 0);
    o.updateMatrix();
    poles.setMatrixAt(k, o.matrix);
    o.position.y = 1.55;
    o.translateZ(-0.03);
    o.updateMatrix();
    back.setMatrixAt(k, o.matrix);
  });
  for (const bend of [-1, 1]) {
    const mine = slots.filter((s) => s.bend === bend);
    if (!mine.length) continue;
    // Seen by an approaching driver, texture +U points to the driver's right.
    const signs = new InstancedMesh(board, new MeshStandardMaterial({ map: face(bend < 0), roughness: 0.5 }), mine.length);
    mine.forEach(({ i }, k) => {
      path.at(i, -bend * (TRACK.railOffset + 0.7), 1.55, o.position);
      o.rotation.set(0, path.yawAt(i) + Math.PI + bend * 0.35, 0);
      o.translateZ(0.05);
      o.updateMatrix();
      signs.setMatrixAt(k, o.matrix);
    });
    out.push(signs);
  }
  return out;
};
