import { PerspectiveCamera, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { TargetSize } from '@/core/config';
import { TAIL_Z } from '@/vehicle/carParts';
import type { VehicleState } from '@/vehicle/types';
import { LAYER } from './layers';
import { createTarget, drawInto, type ExtraView } from './offscreen';

const WIDTH_DEGREES = 78; // the door mirrors use the outer parts, the one inside the middle

/**
 * What is behind the car, in one wide picture that every cockpit mirror shows a part of. The camera hangs
 * behind the tail, so nothing of the player's own car is in the way. Redrawn every second frame, and only
 * while the cockpit is on screen.
 */
export class RearView implements ExtraView {
  private readonly camera = new PerspectiveCamera(20, 4, 0.3, 260);
  private target: WebGLRenderTarget | null = null;
  private stale = true;
  private on = false;

  constructor(size: TargetSize | null, private readonly show: (texture: WebGLRenderTarget['texture'] | null) => void) {
    this.camera.layers.enable(LAYER.ground);
    this.setSize(size);
  }

  setSize(size: TargetSize | null): void {
    this.target?.dispose();
    this.target = size && createTarget(size, false);
    this.stale = true;
    this.show(this.target?.texture ?? null);
    if (!size) return;
    const { camera } = this;
    camera.aspect = size.width / size.height;
    camera.fov = (2 * Math.atan(Math.tan((WIDTH_DEGREES * Math.PI) / 360) / camera.aspect) * 180) / Math.PI;
    camera.updateProjectionMatrix();
  }

  /** Costs nothing while off. */
  setOn(on: boolean): void {
    if (on && !this.on) this.stale = true;
    this.on = on;
  }

  /** A three.js camera looks along its own -Z, which is backwards for a car: no turn needed. */
  follow(s: VehicleState): void {
    if (!this.on) return;
    this.camera.position.set(0, 1.08, TAIL_Z - 0.25).applyQuaternion(s.quaternion).add(s.position);
    this.camera.quaternion.copy(s.quaternion);
    this.camera.rotateX(-0.035);
  }

  draw(renderer: WebGLRenderer, scene: Scene, frame: number): boolean {
    if (!this.on || !this.target || (!this.stale && frame % 2 === 0)) return false;
    this.stale = false;
    this.camera.updateMatrixWorld();
    drawInto(renderer, scene, this.camera, this.target);
    return true;
  }
}
