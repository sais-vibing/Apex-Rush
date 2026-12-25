import { Matrix4, PerspectiveCamera, Vector3, Vector4, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { TargetSize } from '@/core/config';
import { createTarget, drawInto, type ExtraView } from './offscreen';

const REACH = 240;
const TO_UV = new Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

/** Turns `out` into the view a flat mirror at y = 0 shows to `eye`. */
export const mirrorCamera = (eye: PerspectiveCamera, out: PerspectiveCamera): void => {
  const p = eye.matrixWorld.elements;
  out.position.set(p[12]!, -p[13]!, p[14]!);
  // Columns of the matrix are the camera's axes. Reflect "up" and "forward"; lookAt works out the rest.
  out.up.set(p[4]!, -p[5]!, p[6]!);
  out.lookAt(p[12]! - p[8]!, -(p[13]! - p[9]!), p[14]! - p[10]!);
  out.updateMatrixWorld();
  out.fov = eye.fov;
  out.aspect = eye.aspect;
  out.updateProjectionMatrix();
};

/**
 * What the puddles reflect. The circuit is flat, so one mirror plane serves all of them. Drawn on every
 * second frame, on the turns the rear view leaves free, and only when a puddle is in sight.
 */
export class PuddleReflection implements ExtraView {
  private readonly camera = new PerspectiveCamera(55, 1, 0.3, REACH);
  private readonly plane = new Vector4();
  private readonly corner = new Vector4();
  private readonly normal = new Vector3();
  private target: WebGLRenderTarget | null = null;
  private stale = true;

  constructor(
    private readonly eye: PerspectiveCamera, size: TargetSize | null,
    /** Filled with the way from a world position to its place in the picture. Changes only together with the picture. */
    private readonly matrix: Matrix4,
    /** Any puddle on screen? */
    private readonly wanted: (eye: PerspectiveCamera) => boolean,
    private readonly show: (texture: WebGLRenderTarget['texture'] | null) => void,
  ) {
    this.setSize(size);
  }

  setSize(size: TargetSize | null): void {
    this.target?.dispose();
    this.target = size && createTarget(size, true);
    this.stale = true;
    this.show(this.target?.texture ?? null);
  }

  draw(renderer: WebGLRenderer, scene: Scene, frame: number): boolean {
    if (!this.target) return false;
    if (!this.wanted(this.eye)) {
      this.stale = true; // the old picture is worthless when the next puddle appears
      return false;
    }
    if (!this.stale && frame % 2) return false;
    this.stale = false;
    const { camera, matrix } = this;
    mirrorCamera(this.eye, camera);
    matrix.copy(TO_UV).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    this.cutAtRoad();
    drawInto(renderer, scene, camera, this.target);
    return true;
  }

  /** Tilts the near plane into the road, so nothing below it shows up (Lengyel, "Oblique View Frustum"). */
  private cutAtRoad(): void {
    const { camera, plane, corner, normal } = this;
    const view = camera.matrixWorldInverse;
    normal.set(0, 1, 0).transformDirection(view);
    // Distance from the camera to y = 0 along the normal: it hangs below the road by its own height.
    plane.set(normal.x, normal.y, normal.z, camera.position.y);
    const m = camera.projectionMatrix.elements;
    corner.set((Math.sign(plane.x) + m[8]!) / m[0]!, (Math.sign(plane.y) + m[9]!) / m[5]!, -1, (1 + m[10]!) / m[14]!);
    plane.multiplyScalar(2 / plane.dot(corner));
    m[2] = plane.x;
    m[6] = plane.y;
    m[10] = plane.z + 1;
    m[14] = plane.w;
  }
}
