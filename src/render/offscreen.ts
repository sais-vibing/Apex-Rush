import { HalfFloatType, LinearFilter, LinearMipmapLinearFilter, WebGLRenderTarget, type PerspectiveCamera, type Scene, type WebGLRenderer } from 'three';
import type { TargetSize } from '@/core/config';

/** A small second view of the world, drawn before the main picture. */
export interface ExtraView {
  /** `frame` counts up, so views can take turns. Returns true when it drew something. */
  draw(renderer: WebGLRenderer, scene: Scene, frame: number): boolean;
}

export const createTarget = ({ width, height }: TargetSize, mipmaps: boolean): WebGLRenderTarget =>
  new WebGLRenderTarget(width, height, {
    type: HalfFloatType, samples: mipmaps ? 0 : 4, generateMipmaps: mipmaps, minFilter: mipmaps ? LinearMipmapLinearFilter : LinearFilter, magFilter: LinearFilter,
  });

/** Draws the scene as it is: no new shadow maps and no matrix updates, which belong to the main picture. */
export const drawInto = (renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera, target: WebGLRenderTarget): void => {
  const { shadowMap } = renderer;
  const before = renderer.getRenderTarget();
  shadowMap.autoUpdate = false;
  renderer.setRenderTarget(target);
  renderer.clear();
  renderer.render(scene, camera);
  renderer.setRenderTarget(before);
  shadowMap.autoUpdate = true;
};
