import { inTime } from '@/core/async';
import { pickQuality } from '@/core/config';
import { Game } from '@/core/Game';
import { browserStore, loadProfile, loadSettings } from '@/core/settings';
import { roomFromSearch } from '@/net/invite';
import { loadJolt } from '@/physics/loadJolt';
import { installCarParts } from '@/vehicle/carParts';

declare global {
  interface Window {
    /** Dev builds only. Console access and automated checks. */
    __game?: Game;
  }
}

const boot = document.getElementById('boot')!;

/** What the graphics chip calls itself. Opens a WebGL context only to ask, so call it once. */
const gpuName = (): string => {
  const gl = document.createElement('canvas').getContext('webgl');
  if (!gl) return '';
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
  gl.getExtension('WEBGL_lose_context')?.loseContext(); // phones allow only a few
  return name;
};

/** Phones may take the graphics memory back while locked. The address keeps the room, so a reload returns to it. */
const offerReload = (): void => {
  boot.textContent = 'The graphics stopped. Tap to reload.';
  delete boot.dataset.done;
  boot.addEventListener('click', () => location.reload(), { once: true });
};

const GLB_URL = '/models/supercar.glb';

/** The Blender car, when there is one. Without it nothing is requested. Any problem leaves the built-in car. */
const loadCar = async (choice: string | null): Promise<void> => {
  if (choice !== 'glb' && (!__GLB_CAR__ || choice === 'code')) return;
  try {
    const { loadGlbCar } = await import('@/vehicle/glbCar');
    installCarParts(await inTime(loadGlbCar(GLB_URL), 30_000));
  } catch (error) {
    console.warn(`Using the built-in car, because ${GLB_URL} didn't load:`, error);
  }
};

const start = async (): Promise<void> => {
  const query = new URLSearchParams(location.search);
  const physics = query.get('physics') === 'mock' ? null : loadJolt();
  physics?.catch(() => {}); // the game reports it, but may start waiting only after it has failed
  // Canvas textures bake text once, so the typeface has to be ready first. A failed font is not fatal.
  await Promise.allSettled([
    loadCar(query.get('car')),
    document.fonts.load('700 48px "Barlow Condensed"'),
    document.fonts.load('italic 700 48px "Barlow Condensed"'),
  ]);
  const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
  el('game').addEventListener('webglcontextlost', offerReload, { once: true });
  const store = browserStore();
  const settings = loadSettings(store);
  const game = new Game(
    { canvas: el('game'), hud: el('hud'), tags: el('tags'), touch: el('touch'), ui: el('ui'), toasts: el('toasts') },
    {
      settings,
      quality: pickQuality(location.search, settings.quality, matchMedia('(pointer: coarse)').matches, gpuName),
      profile: loadProfile(store),
      invitedTo: roomFromSearch(location.search),
      physics,
    },
  );
  game.start();
  boot.dataset.done = '';
  if (import.meta.env.DEV) window.__game = game;
  import.meta.hot?.dispose(() => game.dispose());
};

start().catch((error: unknown) => {
  console.error(error);
  boot.textContent = "The race couldn't start. Check that WebGL2 and hardware acceleration are on in your browser, then reload.";
});
