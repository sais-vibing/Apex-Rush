import { pickQuality } from '@/core/config';
import { Game } from '@/core/Game';
import { browserStore, loadProfile, loadSettings } from '@/core/settings';
import { roomFromSearch } from '@/net/invite';
import { loadJolt } from '@/physics/loadJolt';

declare global {
  interface Window {
    /** Dev builds only. Console access and automated checks. */
    __game?: Game;
  }
}

const boot = document.getElementById('boot')!;

const start = async (): Promise<void> => {
  const physics = new URLSearchParams(location.search).get('physics') === 'mock' ? null : loadJolt();
  physics?.catch(() => {}); // the game reports it, but may start waiting only after it has failed
  // Canvas textures bake text once, so the typeface has to be ready first. A failed font is not fatal.
  await Promise.allSettled([
    document.fonts.load('700 48px "Barlow Condensed"'),
    document.fonts.load('italic 700 48px "Barlow Condensed"'),
  ]);
  const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
  const store = browserStore();
  const settings = loadSettings(store);
  const game = new Game(
    { canvas: el('game'), hud: el('hud'), tags: el('tags'), touch: el('touch'), ui: el('ui') },
    {
      settings,
      quality: pickQuality(location.search, settings.quality, matchMedia('(pointer: coarse)').matches),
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
