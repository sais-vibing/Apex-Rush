import './menus.css';
import { DEADZONE_RANGE, FOV_RANGE, STEERING_RANGE, VOLUME_RANGE, type Settings } from '@/core/settings';
import type { QualityName } from '@/core/config';
import { copyText, type Reach } from '@/net/invite';
import {
  cleanName, cleanRoomCode, LAP_CHOICES, MAX_PLAYERS, NAME_MAX, PAINT_IDS, type PaintId, type Profile, type ResultRow, type RoomView,
} from '@/net/protocol';
import type { FailReason } from '@/race/Session';
import type { Phase } from '@/race/phase';
import { PAINTS } from '@/vehicle/paints';
import { button, h } from './dom';
import { formatTime, pingLevel } from './format';

export interface MenuActions {
  profile(p: Profile): void;
  host(): void;
  join(code: string): void;
  solo(): void;
  resume(): void;
  resetCar(): void;
  exitToLobby(): void;
  exitToMenu(): void;
  settings(s: Settings): void;
  ready(on: boolean): void;
  laps(n: number): void;
  start(): void;
}

export interface MenuState {
  phase: Phase;
  paused: boolean;
  connecting: boolean;
  room: RoomView | null;
  myId: number;
  results: { rows: readonly ResultRow[]; over: boolean };
}

export interface Invite {
  url: string;
  qr: string;
  reach: Reach;
}

const REACH_NOTE: Record<Reach, string> = {
  internet: 'Scan with a phone camera, or send the link. It works on any internet connection.',
  wifi: 'Only phones on your Wi-Fi can open this. Start the game with "npm run online" to invite anyone.',
  device: 'This link only works on this computer. Connect to Wi-Fi so friends can join.',
};

const FAILURES: Record<FailReason, string> = {
  'not-found': "That room doesn't exist or has closed. Check the code, or host a new one.",
  full: `That room is full. Rooms hold ${MAX_PLAYERS} players.`,
  busy: 'The server has no space for another room right now. Try again in a minute.',
  'bad-request': "The server didn't accept that. Change your username and try again.",
  unreachable: "Couldn't reach the game server. Check that it's running and that you're online, then try again.",
  lost: 'The connection to the room dropped. Join again to continue.',
};

type Overlay = 'none' | 'settings' | 'invite';

/** Every screen outside the driving HUD. Built once; `render` shows the one that fits the state. */
export class Menus {
  private overlay: Overlay = 'none';
  private state: MenuState | null = null;
  private shown = '';
  private readonly screens: Record<'menu' | 'lobby' | 'pause' | 'results' | 'settings' | 'invite', HTMLElement>;
  private readonly menu: ReturnType<Menus['buildMenu']>;
  private readonly lobby: ReturnType<Menus['buildLobby']>;
  private readonly pause: ReturnType<Menus['buildPause']>;
  private readonly results: ReturnType<Menus['buildResults']>;
  private readonly inviteCard: ReturnType<Menus['buildInviteBlock']>;
  private muteSwitch!: HTMLInputElement;

  constructor(root: HTMLElement, private readonly act: MenuActions, private profile: Profile, private settings: Settings, quality: QualityName, invitedTo: string) {
    this.menu = this.buildMenu();
    this.lobby = this.buildLobby();
    this.pause = this.buildPause();
    this.results = this.buildResults();
    this.inviteCard = this.buildInviteBlock();
    this.screens = {
      menu: this.menu.el,
      lobby: this.lobby.el,
      pause: this.pause.el,
      results: this.results.el,
      settings: this.buildSettings(quality),
      invite: dialog('Invite friends', 'invite', this.inviteCard.el, button('Close', () => this.show('none'), 'primary')),
    };
    for (const el of Object.values(this.screens)) el.hidden = true;
    root.append(...Object.values(this.screens));
    this.setInvited(invitedTo);
  }

  // --- Called by the game ---------------------------------------------------------------------

  render(state: MenuState): void {
    const { phase, paused, room } = state;
    if (this.state && this.state.phase !== phase) this.overlay = 'none';
    this.state = state;
    const base = phase === 'menu' ? 'menu' : phase === 'lobby' ? 'lobby' : phase === 'finished' ? 'results' : paused ? 'pause' : '';
    const current = this.overlay !== 'none' ? this.overlay : base;
    for (const [name, el] of Object.entries(this.screens)) el.hidden = name !== current;

    this.menu.setBusy(state.connecting);
    if (room) this.lobby.update(room, state.myId);
    this.pause.setMultiplayer(room !== null);
    this.results.update(state.results, state.myId);
    if (current !== this.shown) {
      this.shown = current;
      // Keyboard users land on the main action of whatever just opened.
      if (current && current !== 'menu' && !matchMedia('(pointer: coarse)').matches) this.screens[current as keyof Menus['screens']].querySelector<HTMLElement>('.btn.primary:not([hidden])')?.focus({ preventScroll: true });
    }
  }

  /** Returns true when Escape closed something here. */
  escape(): boolean {
    if (this.overlay === 'none') return false;
    this.show('none');
    return true;
  }

  toggleInvite(): void {
    this.show(this.overlay === 'invite' ? 'none' : 'invite');
  }

  setInvite(invite: Invite): void {
    this.lobby.invite.set(invite);
    this.lobby.setReach(invite.reach);
    this.inviteCard.set(invite);
  }

  setPings(pings: ReadonlyMap<number, number>): void {
    this.lobby.setPings(pings);
  }

  /** Muted with the key or the HUD button. The panel keeps its own copy, or the next slider would undo it. */
  setMuted(on: boolean): void {
    this.settings = { ...this.settings, muted: on };
    this.muteSwitch.checked = on;
  }

  /** While the physics engine loads, nothing can be started. */
  setLoading(on: boolean): void {
    this.menu.setLoading(on);
  }

  say(text: string): void {
    this.menu.error.textContent = text;
  }

  fail(reason: FailReason, code: string | null): void {
    this.menu.error.textContent = FAILURES[reason];
    this.setInvited(code ?? '');
  }

  // --- Screens --------------------------------------------------------------------------------

  private show(overlay: Overlay): void {
    this.overlay = overlay;
    if (this.state) this.render(this.state);
  }

  /** With a room code the menu shrinks to name, colour and one Join button. */
  private setInvited(code: string): void {
    this.menu.setInvited(code);
  }

  private buildMenu() {
    const error = h('p', { class: 'error', role: 'alert' });
    const nameHint = h('p', { class: 'error', id: 'name-hint' });
    const name = h('input', {
      id: 'username', type: 'text', maxlength: NAME_MAX, autocomplete: 'nickname', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done',
      'aria-describedby': 'name-hint', value: this.profile.name,
      onInput: () => commit({ ...this.profile, name: cleanName(name.value) }),
      onKeydown: (e: KeyboardEvent) => e.key === 'Enter' && name.blur(),
    });
    const paintName = h('span', { class: 'value' }, PAINTS[this.profile.paint].label);
    const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Car colour' }, ...PAINT_IDS.map((id) => {
      const input = h('input', { type: 'radio', name: 'paint', value: id, 'aria-label': PAINTS[id].label, onChange: () => commit({ ...this.profile, paint: id as PaintId }) });
      input.checked = id === this.profile.paint;
      return h('label', { style: `--paint:${PAINTS[id].swatch}`, title: PAINTS[id].label }, input, h('i'));
    }));

    const host = button('Host a room', () => go(() => this.act.host()), 'primary');
    const code = h('input', {
      id: 'room-code', type: 'text', maxlength: 6, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', enterkeyhint: 'go', placeholder: 'Room code',
      'aria-label': 'Room code', onInput: () => {
        code.value = cleanRoomCode(code.value);
        refresh();
      },
      onKeydown: (e: KeyboardEvent) => e.key === 'Enter' && join.click(),
    });
    const join = button('Join', () => go(() => this.act.join(code.value)));
    const solo = button('Solo practice', () => go(() => this.act.solo()));
    const settings = button('Settings', () => this.show('settings'), 'quiet');
    const full = h('div', { class: 'stack' }, host, h('div', { class: 'join' }, code, join), h('div', { class: 'row' }, solo, settings));

    let invitedTo = '';
    const joinInvited = button('Join', () => go(() => this.act.join(invitedTo)), 'primary');
    const decline = button('Play something else', () => this.setInvited(''), 'quiet');
    const invited = h('div', { class: 'stack' }, joinInvited, decline);
    let busy = false;
    let loading = false;

    const go = (action: () => void): void => {
      error.textContent = '';
      action();
    };
    const refresh = (): void => {
      const named = this.profile.name !== '';
      nameHint.textContent = named ? '' : 'Enter a username to race.';
      name.setAttribute('aria-invalid', String(!named));
      const locked = busy || loading || !named;
      for (const b of [host, solo, joinInvited]) {
        b.disabled = locked;
        b.setAttribute('aria-busy', String(loading));
      }
      join.disabled = locked || code.value.length < 4;
      joinInvited.textContent = busy ? 'Joining' : `Join room ${invitedTo}`;
      host.textContent = busy ? 'Connecting' : 'Host a room';
    };
    const commit = (p: Profile): void => {
      this.profile = p;
      paintName.textContent = PAINTS[p.paint].label;
      refresh();
      if (p.name) this.act.profile(p);
    };
    refresh();

    const el = h('main', { class: 'screen menu' },
      h('div', { class: 'panel-ui' },
        h('h1', {}, 'Apex Rush'),
        h('div', { class: 'field' }, h('label', { for: 'username' }, 'Username'), name, nameHint),
        h('div', { class: 'field' }, h('div', { class: 'label' }, 'Car colour', paintName), swatches),
        error, full, invited));
    return {
      el, error,
      setBusy: (on: boolean) => {
        if (busy === on) return;
        busy = on;
        refresh();
      },
      setLoading: (on: boolean) => {
        loading = on;
        refresh();
      },
      setInvited: (to: string) => {
        invitedTo = to;
        full.hidden = to !== '';
        invited.hidden = to === '';
        refresh();
      },
    };
  }

  private buildInviteBlock() {
    const qr = h('div', { class: 'qr', role: 'img', 'aria-label': 'QR code with the invite link' });
    const link = h('p', { class: 'link' });
    const note = h('p', { class: 'note' });
    let url = '';
    let timer = 0;
    const copy = button('Copy invite link', () => {
      void copyText(url).then((ok) => {
        copy.textContent = ok ? 'Copied!' : 'Select the link and copy it';
        window.clearTimeout(timer);
        timer = window.setTimeout(() => (copy.textContent = 'Copy invite link'), 2000);
      });
    });
    return {
      el: h('div', { class: 'invite-block' }, qr, h('div', { class: 'stack' }, note, link, copy)),
      set: (invite: Invite) => {
        url = invite.url;
        qr.innerHTML = invite.qr; // generated from our own URL by the qrcode library
        link.textContent = invite.url;
        note.textContent = REACH_NOTE[invite.reach];
      },
    };
  }

  private buildLobby() {
    const code = h('strong');
    const reach = h('span', { class: 'reach', role: 'status' });
    let pings: ReadonlyMap<number, number> = new Map();
    const pingOf = new Map<number, HTMLElement>();
    const count = h('span', { class: 'value' });
    const list = h('ul', { class: 'players' });
    const invite = this.buildInviteBlock();
    const laps = h('div', { class: 'segments', role: 'radiogroup', 'aria-label': 'Laps' });
    const lapInputs = LAP_CHOICES.map((n) => {
      const input = h('input', { type: 'radio', name: 'laps', value: n, onChange: () => this.act.laps(n) });
      laps.append(h('label', {}, input, h('span', {}, String(n))));
      return input;
    });
    const status = h('p', { class: 'note', role: 'status' });
    let ready = false;
    const readyButton = button('Ready', () => this.act.ready(!ready), 'primary');
    const start = button('Start race', () => this.act.start(), 'primary');

    const setPings = (next: ReadonlyMap<number, number>): void => {
      pings = next;
      for (const [id, el] of pingOf) {
        const ms = pings.get(id);
        el.textContent = ms === undefined ? '' : `${ms} ms`;
        el.dataset.level = ms === undefined ? '' : pingLevel(ms);
      }
    };
    const setReach = (to: Reach): void => {
      reach.dataset.reach = to;
      reach.textContent = to === 'internet' ? 'PUBLIC ONLINE' : 'LOCAL WI-FI ONLY';
    };

    const update = (room: RoomView, myId: number): void => {
      const me = room.players.find((p) => p.id === myId);
      const host = room.hostId === myId;
      const waiting = room.players.filter((p) => p.id !== room.hostId && !p.ready).length;
      const open = room.phase === 'lobby';
      ready = me?.ready ?? false;
      code.textContent = room.code;
      count.textContent = `${room.players.length} of ${MAX_PLAYERS}`;
      pingOf.clear();
      for (const p of room.players) pingOf.set(p.id, h('span', { class: 'ping', title: 'Delay to the server and back' }));
      list.replaceChildren(...room.players.map((p) =>
        h('li', {},
          h('i', { class: 'dot', style: `--paint:${PAINTS[p.paint].swatch}` }),
          h('span', { class: 'name' }, p.name, p.id === myId ? h('small', {}, 'you') : null),
          pingOf.get(p.id)!,
          p.id === room.hostId ? h('span', { class: 'badge' }, 'Host') : null,
          h('span', { class: 'status', 'data-ready': p.ready || p.id === room.hostId }, p.racing ? 'On track' : p.id === room.hostId ? '' : p.ready ? 'Ready' : 'Not ready'))));
      setPings(pings);
      lapInputs.forEach((input) => {
        input.checked = Number(input.value) === room.laps;
        input.disabled = !host || !open;
      });
      start.hidden = !host;
      readyButton.hidden = host;
      start.disabled = readyButton.disabled = !open;
      start.textContent = waiting ? 'Start without waiting' : 'Start race';
      readyButton.textContent = ready ? "I'm not ready" : "I'm ready";
      readyButton.classList.toggle('primary', !ready);
      status.textContent = !open ? "A race is running. You're in the next one."
        : host ? (room.players.length === 1 ? 'Invite friends, or start alone.' : waiting ? `${waiting} not ready yet.` : 'Everyone is ready.')
        : ready ? 'Waiting for the host to start.' : 'Press the button when you are ready to race.';
    };

    const el = h('main', { class: 'screen lobby' },
      h('div', { class: 'panel-ui' },
        h('div', { class: 'lobby-head' }, h('h1', { class: 'code' }, h('span', {}, 'Room'), code), reach),
        h('div', { class: 'columns' },
          h('section', { class: 'stack' },
            h('div', { class: 'label' }, 'Players', count), list,
            h('div', { class: 'label' }, 'Laps'), laps),
          invite.el),
        status,
        h('div', { class: 'row actions' }, start, readyButton, button('Leave room', () => this.act.exitToMenu(), 'quiet'))));
    return { el, invite, update, setPings, setReach };
  }

  private buildPause() {
    const note = h('p', { class: 'note' }, 'The race keeps going while this is open.');
    const toLobby = button('Exit to lobby', () => this.act.exitToLobby());
    const el = dialog('Paused', 'pause', note,
      button('Resume', () => this.act.resume(), 'primary'),
      button('Settings', () => this.show('settings')),
      button('Reset car', () => this.act.resetCar()),
      toLobby,
      button('Exit to main menu', () => this.act.exitToMenu()));
    return {
      el,
      setMultiplayer: (on: boolean) => {
        note.hidden = toLobby.hidden = !on;
      },
    };
  }

  private buildResults() {
    const title = h('h2');
    const note = h('p', { class: 'note', role: 'status' });
    const body = h('tbody');
    const el = h('section', { class: 'screen dialog results' },
      h('div', { class: 'panel-ui' }, title,
        h('table', {}, h('thead', {}, h('tr', {}, ...['Pos', 'Driver', 'Time', 'Best lap'].map((t) => h('th', { scope: 'col' }, t)))), body),
        note,
        h('div', { class: 'row actions' }, button('Back to lobby', () => this.act.exitToLobby(), 'primary'), button('Exit to main menu', () => this.act.exitToMenu(), 'quiet'))));
    return {
      el,
      update: ({ rows, over }: MenuState['results'], myId: number) => {
        const place = rows.findIndex((r) => r.id === myId);
        const mine = rows[place];
        title.textContent = mine?.status === 'finished' ? (place === 0 ? 'You won' : `You finished ${ordinal(place + 1)}`) : mine?.status === 'dnf' ? 'Out of time' : 'Finished';
        note.textContent = over ? '' : 'Waiting for the others to finish.';
        body.replaceChildren(...rows.map((r, i) =>
          h('tr', { 'data-me': r.id === myId },
            h('td', {}, r.status === 'finished' ? String(i + 1) : ''),
            h('td', {}, h('i', { class: 'dot', style: `--paint:${PAINTS[r.paint].swatch}` }), r.name),
            h('td', {}, r.status === 'finished' ? formatTime(r.time) : r.status === 'dnf' ? 'Did not finish' : 'Racing'),
            h('td', {}, r.best === null ? '' : formatTime(r.best)))));
      },
    };
  }

  private buildSettings(quality: QualityName): HTMLElement {
    const change = (patch: Partial<Settings>): void => {
      this.settings = { ...this.settings, ...patch };
      this.act.settings(this.settings);
    };
    const choices = h('div', { class: 'segments', role: 'radiogroup', 'aria-label': 'Graphics quality' }, ...(['high', 'medium', 'low'] as const).map((q) => {
      const input = h('input', { type: 'radio', name: 'quality', value: q, onChange: () => change({ quality: q }) });
      input.checked = q === quality;
      return h('label', {}, input, h('span', {}, q[0]!.toUpperCase() + q.slice(1)));
    }));
    const toggle = (label: string, key: 'ownNametag' | 'showFps' | 'muted'): HTMLElement => {
      const input = h('input', { type: 'checkbox', role: 'switch', onChange: () => change({ [key]: input.checked }) });
      input.checked = this.settings[key];
      if (key === 'muted') this.muteSwitch = input;
      return h('label', { class: 'toggle' }, h('span', {}, label), input);
    };
    const slider = (label: string, key: 'steering' | 'fov' | 'deadzone' | 'volume', range: { min: number; max: number; step: number }, format: (v: number) => string): HTMLElement => {
      const value = h('span', { class: 'value' }, format(this.settings[key]));
      const input = h('input', { type: 'range', ...range, onInput: () => {
        value.textContent = format(input.valueAsNumber);
        change({ [key]: input.valueAsNumber });
      } });
      input.valueAsNumber = this.settings[key];
      return h('label', { class: 'field' }, h('span', { class: 'label' }, label, value), input);
    };
    return dialog('Settings', 'settings',
      h('div', { class: 'field' }, h('div', { class: 'label' }, 'Graphics quality'), choices,
        h('p', { class: 'note' }, 'High has the longest shadows and the sharpest mirrors and puddles. Low turns mirrors and puddles off and draws less smoke. The number of trees and spectators and the road detail change next time you load the game.')),
      slider('Master volume', 'volume', VOLUME_RANGE, (v) => `${Math.round(v * 100)}%`),
      toggle('Mute sound', 'muted'),
      toggle('Show my name tag in chase view', 'ownNametag'),
      toggle('Show FPS', 'showFps'),
      slider('Steering sensitivity', 'steering', STEERING_RANGE, (v) => `${v.toFixed(2)}x`),
      slider('Gamepad stick deadzone', 'deadzone', DEADZONE_RANGE, (v) => `${Math.round(v * 100)}%`),
      slider('Field of view', 'fov', FOV_RANGE, (v) => `${v}°`),
      button('Done', () => this.show('none'), 'primary'));
  }
}

const dialog = (title: string, name: string, ...content: (Node | string)[]): HTMLElement =>
  h('section', { class: `screen dialog ${name}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('div', { class: 'panel-ui stack' }, h('h2', {}, title), ...content));

const ordinal = (n: number): string => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
