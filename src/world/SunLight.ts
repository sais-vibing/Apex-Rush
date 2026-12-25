import { DirectionalLight, Vector3, type Scene } from 'three';
import type { Cascade, Quality } from '@/core/config';
import { LAYER } from '@/render/layers';
import { SUN_COLOR, SUN_DIRECTION, SUN_INTENSITY } from './sun';

const DISTANCE = 220; // from the light to the middle of its map: enough for the far map's edges and the hills

/**
 * The sun and its two shadow maps: a sharp one around the car and a wide one down the road. Each belongs
 * to a DirectionalLight, so three.js handles textures, matrices and skipped updates. The patched light
 * loop in `render/shaders.ts` shades with light 0 only and blends the two maps.
 *
 * Map origins snap to whole texels, which stops shadow edges from crawling as the car moves.
 */
export class SunLight {
  private readonly near = new DirectionalLight(SUN_COLOR, SUN_INTENSITY);
  private readonly far = new DirectionalLight(0x000000, 0);
  private readonly right = new Vector3();
  private readonly up = new Vector3();
  private readonly center = new Vector3();
  private cascades: Pick<Quality, 'nearShadow' | 'farShadow'>;
  private farStale = true;

  constructor(scene: Scene, quality: Quality) {
    this.cascades = quality;
    this.right.crossVectors(new Vector3(0, 1, 0), SUN_DIRECTION).normalize();
    this.up.crossVectors(SUN_DIRECTION, this.right).normalize();
    for (const light of [this.near, this.far]) {
      light.castShadow = true;
      const { shadow } = light;
      shadow.camera.near = 1;
      shadow.camera.far = DISTANCE * 2;
      for (const layer of Object.values(LAYER)) shadow.camera.layers.enable(layer);
      scene.add(light, light.target); // order matters: the shader takes the first as the sun
    }
    this.near.shadow.normalBias = 0.02;
    this.near.shadow.bias = -0.00008;
    this.near.shadow.radius = 1.6;
    this.far.shadow.normalBias = 0.12;
    this.far.shadow.bias = -0.0005;
    this.far.shadow.autoUpdate = false;
    this.setQuality(quality);
  }

  setQuality(quality: Quality): void {
    this.cascades = quality;
    this.fit(this.near, quality.nearShadow);
    this.fit(this.far, quality.farShadow);
    this.farStale = true;
  }

  /**
   * Coverage sits ahead of the car, where the camera is looking. `frame` is the pipeline's count before
   * drawing: that puts the far map on the frames without a puddle reflection.
   */
  follow(position: Vector3, yaw: number, frame: number): void {
    const { nearShadow, farShadow } = this.cascades;
    this.aim(this.near, nearShadow, position, yaw);
    if (!this.farStale && frame % farShadow.every) return;
    this.farStale = false;
    this.aim(this.far, farShadow, position, yaw);
    this.far.shadow.needsUpdate = true;
  }

  private fit({ shadow }: DirectionalLight, { size, radius: r }: Cascade): void {
    shadow.mapSize.set(size, size);
    shadow.camera.left = shadow.camera.bottom = -r;
    shadow.camera.right = shadow.camera.top = r;
    shadow.camera.updateProjectionMatrix();
    shadow.map?.depthTexture?.dispose();
    shadow.map?.dispose();
    shadow.map = null; // the renderer allocates one of the new size on the next update
  }

  private aim(light: DirectionalLight, { size, radius }: Cascade, position: Vector3, yaw: number): void {
    const ahead = radius * 0.58;
    const texel = (2 * radius) / size;
    const c = this.center.set(position.x + Math.sin(yaw) * ahead, 0, position.z + Math.cos(yaw) * ahead);
    const a = c.dot(this.right);
    const b = c.dot(this.up);
    c.addScaledVector(this.right, Math.round(a / texel) * texel - a);
    c.addScaledVector(this.up, Math.round(b / texel) * texel - b);
    light.target.position.copy(c);
    light.position.copy(c).addScaledVector(SUN_DIRECTION, DISTANCE);
  }
}
