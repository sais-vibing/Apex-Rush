import { FogExp2, HalfFloatType, NoToneMapping, PCFShadowMap, SRGBColorSpace, WebGLRenderer, type Camera, type Scene } from 'three';
import {
  BloomEffect, EffectComposer, EffectPass, KernelSize, RenderPass, SMAAEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from 'postprocessing';
import type { Quality } from '@/core/config';
import { HAZE } from '@/world/sun';
import type { ExtraView } from './offscreen';
import './shaders'; // patches three.js before the first shader is compiled
import { ResolutionGovernor } from './ResolutionGovernor';

/**
 * Scene (linear HDR, half float) -> bloom above 1.0 -> ACES filmic -> vignette -> sRGB.
 *
 * ACES runs as the last effect, NOT through renderer.toneMapping. Tone mapping in the renderer would
 * squash everything into 0..1 before bloom, and a "> 1.0" threshold could never trigger.
 */
export class RenderPipeline {
  readonly renderer: WebGLRenderer;
  private readonly composer: EffectComposer;
  private readonly governor: ResolutionGovernor;
  private readonly size = { width: 1, height: 1 };
  /** Mirrors and puddles, in turn order. */
  readonly extraViews: ExtraView[] = [];
  /** Pictures drawn so far. */
  frame = 0;
  /** SMAA needs finished colours, so it gets its own pass. Only used when MSAA is off. */
  private smaa: EffectPass | null = null;

  constructor(canvas: HTMLCanvasElement, private readonly scene: Scene, private readonly camera: Camera, quality: Quality) {
    const renderer = new WebGLRenderer({ canvas, powerPreference: 'high-performance', antialias: false, stencil: false, depth: false });
    this.renderer = renderer;
    this.governor = new ResolutionGovernor(Math.min(window.devicePixelRatio, quality.maxPixelRatio));
    renderer.setPixelRatio(this.governor.pixelRatio);
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = NoToneMapping;
    renderer.toneMappingExposure = 1; // still read by ToneMappingEffect
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    renderer.info.autoReset = false; // otherwise it only reports the last fullscreen pass

    scene.fog = new FogExp2(HAZE, 0.0017); // height fog comes on top, see shaders.ts
    scene.matrixWorldAutoUpdate = false; // `render` does it once for all views

    this.composer = new EffectComposer(renderer, { frameBufferType: HalfFloatType, multisampling: quality.msaa });
    this.composer.addPass(new RenderPass(scene, camera));
    const bloom = new BloomEffect({
      mipmapBlur: true, luminanceThreshold: 1, luminanceSmoothing: 0.25, intensity: 0.85, radius: 0.68, kernelSize: KernelSize.MEDIUM,
    });
    const aces = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    const vignette = new VignetteEffect({ offset: 0.28, darkness: 0.42 });
    this.composer.addPass(new EffectPass(camera, bloom, aces, vignette));
    this.setSmaa(quality.msaa === 0);
  }

  /** Applies at once: resolution cap, multisampling and SMAA. */
  setQuality(quality: Quality): void {
    this.governor.setMax(Math.min(window.devicePixelRatio, quality.maxPixelRatio));
    this.renderer.setPixelRatio(this.governor.pixelRatio);
    this.composer.multisampling = quality.msaa;
    this.setSmaa(quality.msaa === 0);
    this.composer.setSize(this.size.width, this.size.height);
  }

  private setSmaa(on: boolean): void {
    if (on === (this.smaa !== null)) return;
    if (this.smaa) {
      this.composer.removePass(this.smaa);
      this.smaa.dispose();
      this.smaa = null;
    } else {
      this.smaa = new EffectPass(this.camera, new SMAAEffect());
      this.composer.addPass(this.smaa);
    }
  }

  get pixelRatio(): number {
    return this.governor.pixelRatio;
  }

  resize(width: number, height: number): void {
    Object.assign(this.size, { width, height });
    this.composer.setSize(width, height);
  }

  render(dt: number): void {
    if (this.governor.sample(dt)) {
      this.renderer.setPixelRatio(this.governor.pixelRatio);
      this.composer.setSize(this.size.width, this.size.height);
    }
    this.renderer.info.reset();
    this.scene.updateMatrixWorld();
    this.frame++;
    for (const view of this.extraViews) view.draw(this.renderer, this.scene, this.frame);
    this.composer.render(dt);
  }
}
