import { roadX, roadY, LENGTH } from './route.js';

const BASE_ALTITUDE = 4718;
const MAX_KMH = 140;
const LIMIT_KMH = 100;
const ARC_START = 135; // SVG angles: 0° points right, clockwise is positive
const ARC_SWEEP = 270;
const PAD_LABELS = {
  xbox: { a: 'A', x: 'X', y: 'Y', lt: 'LT', rt: 'RT', menu: 'Menu', view: 'View' },
  ps: { a: '×', x: '□', y: '△', lt: 'L2', rt: 'R2', menu: 'Options', view: 'Create' },
  shanwan: { a: '×', x: '□', y: '△', lt: 'L1/L2', rt: 'R1/R2', menu: 'Start', view: 'Select' },
};
const TOAST_MS = 3200;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const angleOf = (kmh) => ARC_START + (clamp(kmh, 0, MAX_KMH) / MAX_KMH) * ARC_SWEEP;
const altitudeAt = (s) => Math.round(BASE_ALTITUDE + roadY(s));

function polar(r, deg) {
  const a = (deg * Math.PI) / 180;
  return `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`;
}

function arc(r, from, to) {
  return `M${polar(r, from)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${polar(r, to)}`;
}

function buildDial(dial) {
  let svg = `<path class="rail" d="${arc(92, ARC_START, ARC_START + ARC_SWEEP)}"/>`;
  svg += `<path class="limit" d="${arc(95, angleOf(LIMIT_KMH), ARC_START + ARC_SWEEP)}"/>`;
  for (let v = 0; v <= MAX_KMH; v += 2) {
    const major = v % 20 === 0;
    const mid = !major && v % 10 === 0;
    const inner = major ? 77 : mid ? 82 : 86;
    const cls = `tick${major ? ' major' : mid ? ' mid' : ''}${v >= LIMIT_KMH ? ' high' : ''}`;
    svg += `<path class="${cls}" d="M${polar(inner, angleOf(v))}L${polar(90, angleOf(v))}"/>`;
  }
  for (let v = 0; v <= MAX_KMH; v += 20) {
    const [x, y] = polar(61, angleOf(v)).split(' ');
    svg += `<text x="${x}" y="${y}">${v}</text>`;
  }
  svg += `<path class="sweep" pathLength="100" stroke-dasharray="0 100" d="${arc(92, ARC_START, ARC_START + ARC_SWEEP)}"/>`;
  dial.innerHTML = svg;
  return dial.querySelector('.sweep');
}

// Route heading and upcoming bends. Increasing roadX means to the right.
function roadHeading(s) {
  const a = clamp(s - 4, 0, LENGTH);
  const b = clamp(s + 4, 0, LENGTH);
  return b > a ? Math.atan2(roadX(b) - roadX(a), b - a) : 0;
}

function nextTurn(s) {
  for (let d = 0; d <= 240 && s + d < LENGTH - 40; d += 10) {
    const delta = roadHeading(s + d + 45) - roadHeading(s + d);
    if (Math.abs(delta) > 0.15) return { d, right: delta > 0, sharp: Math.abs(delta) > 0.45 };
  }
  return null;
}

function formatTime(seconds) {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const m = Math.floor(tenths / 600);
  const s = ((tenths % 600) / 10).toFixed(1).padStart(4, '0');
  return `${String(m).padStart(2, '0')}:${s}`;
}

function gearFor(speed, kmh) {
  if (speed < -0.3) return 'R';
  if (speed < 0.3) return 'N';
  return `D${1 + [23, 45, 67, 88].filter((limit) => kmh >= limit).length}`;
}

export function createUI(action, input) {
  const $ = (id) => document.getElementById(id);
  const root = $('ui');
  const el = Object.fromEntries(
    ['altitude', 'btn-camera', 'btn-sound', 'notice', 'notice-text', 'dial', 'needle', 'speed', 'gear',
      'turn', 'turn-text', 'remain', 'track', 'fill', 'car', 'keys', 'restore', 'pause', 'finish',
      'help', 'help-toggle', 'finish-alt', 'finish-time', 'finish-speed', 'loader', 'loader-title',
      'loader-text', 'reload', 'pad-keys', 'pad-toast', 'pad-toast-text', 'pad-note'].map((id) => [id, $(id)]),
  );
  const nodes = [...el.track.querySelectorAll('.node')];
  const hudParts = [...root.querySelectorAll('.hud, .touch, .restore')];
  const sweep = buildDial(el.dial);

  const setText = (node, value) => {
    const text = String(value);
    if (node.textContent !== text) node.textContent = text;
  };

  // ---------- Touch: count pointers to support multi-touch ----------
  const holds = [...root.querySelectorAll('[data-hold]')].map((button) => ({
    button,
    key: button.dataset.hold,
    pointers: new Set(),
  }));

  function setHold(hold, id, down) {
    const before = hold.pointers.size > 0;
    if (down) hold.pointers.add(id);
    else hold.pointers.delete(id);
    const after = hold.pointers.size > 0;
    if (before === after) return; // do not override state written by the keyboard
    input[hold.key] = after;
    hold.button.classList.toggle('held', after);
  }

  function releaseAll() {
    for (const hold of holds) {
      for (const id of [...hold.pointers]) setHold(hold, id, false);
    }
  }

  for (const hold of holds) {
    hold.button.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      try { hold.button.setPointerCapture(event.pointerId); } catch { /* pointer is already gone */ }
      setHold(hold, event.pointerId, true);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      hold.button.addEventListener(type, (event) => setHold(hold, event.pointerId, false));
    }
  }
  $('touch').addEventListener('contextmenu', (event) => event.preventDefault());
  window.addEventListener('blur', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });

  const enableTouch = () => root.classList.add('is-touch');
  if (window.matchMedia?.('(hover: none) and (pointer: coarse)').matches) enableTouch();
  window.addEventListener('pointerdown', (event) => { if (event.pointerType === 'touch') enableTouch(); }, true);

  // ---------- Buttons ----------
  let startS = null;
  let driving = false;

  function setHelp(open) {
    el.help.hidden = !open;
    el['help-toggle'].setAttribute('aria-expanded', String(open));
  }

  // Mouse clicks do not take focus, so a later Space (handbrake) cannot trigger a button by mistake
  root.addEventListener('mousedown', (event) => {
    if (event.target.closest('button')) event.preventDefault();
  });
  root.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.ui === 'help') setHelp(el.help.hidden);
    const name = button.dataset.action;
    if (!name) return;
    if (event.detail > 0) button.blur();
    if (name === 'restart') {
      releaseAll();
      startS = null;
      driving = false;
    }
    action(name);
    // Reset / hide HUD from the pause menu: go straight back to the game afterwards
    if (overlay === 'pause' && (name === 'reset' || name === 'hud')) action('pause');
  });
  el.reload.addEventListener('click', () => window.location.reload());

  if (!document.fullscreenEnabled && !document.webkitFullscreenEnabled) {
    root.querySelector('.fs').hidden = true;
  }

  // ---------- Gamepad hints ----------
  const padKeys = [...root.querySelectorAll('[data-pad]')];
  let padOn = false;
  let padType = 'xbox';
  let toastTimer = 0;
  let justLost = false; // the disconnect message is still within its time limit
  let lostInPause = false;
  let helpAuto = false;

  // A gamepad cannot click "Help", so open the controls list when paused
  function autoHelp() {
    helpAuto = padOn && overlay === 'pause';
    if (helpAuto) setHelp(true);
  }

  function toast(text) {
    setText(el['pad-toast-text'], text);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = 0;
      justLost = false;
      el['pad-toast'].hidden = true;
    }, TOAST_MS);
  }

  function syncPad(state) {
    const on = !!state.gamepad;
    const type = PAD_LABELS[state.padType] ? state.padType : 'xbox';
    const changed = on !== padOn;
    if (on && (changed || type !== padType)) {
      padType = type;
      for (const node of padKeys) setText(node, PAD_LABELS[type][node.dataset.pad]);
    }
    if (!changed) return;
    padOn = on;
    justLost = !on;
    if (on) lostInPause = false;
    root.classList.toggle('is-pad', on);
    toast(on
      ? `Controller connected · ${PAD_LABELS[padType].menu} shows controls`
      : `Controller lost · ${root.classList.contains('is-touch') ? 'Touch' : 'Keyboard'} controls restored`);
    if (on) autoHelp();
    else if (helpAuto) {
      helpAuto = false;
      setHelp(false);
    }
  }

  function refreshPadMessages() {
    if (overlay !== 'pause') lostInPause = false;
    else if (justLost) lostInPause = true;
    el['pad-note'].hidden = !lostInPause;
    if (lostInPause) {
      setText(el['pad-note'], root.classList.contains('is-touch') ? 'Controller disconnected · Tap to continue' : 'Controller disconnected · Press P to continue');
    }
    el['pad-toast'].hidden = !toastTimer || overlay !== null;
  }

  // ---------- Per-frame refresh ----------
  let shownKmh = 0;
  let lastSeconds = 0;
  let lastTurnS = null;
  let overlay = null;
  let failed = false;

  function showOverlay(next, state) {
    if (next === overlay) return;
    overlay = next;
    releaseAll();
    setHelp(false);
    el.pause.hidden = next !== 'pause';
    el.finish.hidden = next !== 'finish';
    root.classList.toggle('is-overlay', next !== null);
    root.classList.toggle('is-finished', next === 'finish');
    for (const part of hudParts) part.inert = next !== null;

    if (next === 'finish') {
      const seconds = Math.max(0, state.seconds || 0);
      setText(el['finish-alt'], altitudeAt(LENGTH));
      setText(el['finish-time'], formatTime(seconds));
      setText(el['finish-speed'], seconds > 0 ? Math.round((LENGTH / seconds) * 3.6) : 0);
    }
    autoHelp();
    // Focus the dialog itself, so a driving key still held cannot trigger a button
    if (next) el[next].focus({ preventScroll: true });
    else document.activeElement?.blur?.();
  }

  function update(state) {
    // Pointer is synced to the physics clock: frozen when paused, zeroed on restart.
    const dt = clamp(state.seconds - lastSeconds, 0, 0.1);
    // A gamepad restart does not go through a UI button; detect it by the clock resetting
    if (!state.seconds && lastSeconds > 0) {
      startS = null;
      driving = false;
    }
    lastSeconds = state.seconds;
    if (!state.seconds) shownKmh = 0;

    const s = clamp(state.s || 0, 0, LENGTH);
    const speed = state.speed || 0;
    const kmh = Math.abs(speed) * 3.6;

    syncPad(state);
    showOverlay(state.finished ? 'finish' : state.paused ? 'pause' : null, state);
    refreshPadMessages();
    root.classList.toggle('is-hidden', !!state.hidden);
    root.classList.toggle('is-cockpit', !!state.cockpit);
    el.restore.hidden = !state.hidden || overlay !== null;

    const camera = state.cockpit ? 'Switch to chase view' : 'Switch to cockpit view';
    if (el['btn-camera'].getAttribute('aria-label') !== camera) el['btn-camera'].setAttribute('aria-label', camera);
    const muted = String(!!state.muted);
    if (el['btn-sound'].getAttribute('aria-pressed') !== muted) {
      el['btn-sound'].setAttribute('aria-pressed', muted);
      el['btn-sound'].setAttribute('aria-label', state.muted ? 'Turn sound on' : 'Mute');
    }

    // Speedometer: the needle is damped, the number stays live
    shownKmh += (kmh - shownKmh) * (1 - Math.exp(-dt * 11));
    el.needle.setAttribute('transform', `rotate(${angleOf(shownKmh).toFixed(2)})`);
    sweep.setAttribute('stroke-dasharray', `${((clamp(shownKmh, 0, MAX_KMH) / MAX_KMH) * 100).toFixed(2)} 100`);
    setText(el.speed, Math.round(kmh));
    setText(el.gear, gearFor(speed, kmh));
    el.gear.classList.toggle('reverse', speed < -0.3);

    // Altitude and route
    setText(el.altitude, altitudeAt(s));
    const progress = s / LENGTH;
    setText(el.remain, ((LENGTH - s) / 1000).toFixed(2));
    el.fill.style.transform = `scaleX(${progress.toFixed(4)})`;
    el.car.style.left = `${(progress * 100).toFixed(2)}%`;
    el.track.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    nodes.forEach((node, i) => node.classList.toggle('passed', progress >= i / 2 - 0.001));

    if (lastTurnS === null || Math.abs(s - lastTurnS) >= 3) {
      lastTurnS = s;
      const turn = nextTurn(s);
      el.turn.hidden = !turn;
      if (turn) {
        const where = turn.d < 20 ? 'ahead' : `in ${turn.d + 20} m`;
        setText(el['turn-text'], `${turn.sharp ? 'Sharp ' : ''}${turn.right ? (turn.sharp ? 'right' : 'Right') : (turn.sharp ? 'left' : 'Left')} ${where}`);
        el.turn.classList.toggle('left', !turn.right);
      }
    }

    // Off road and wrong way
    const wrongWay = speed > 2 && Math.cos((state.heading || 0) - roadHeading(s)) < -0.25;
    el.notice.hidden = overlay !== null || !(wrongWay || state.offroad);
    if (!el.notice.hidden) setText(el['notice-text'], wrongWay ? 'Wrong way' : 'Off route');

    // Starting key hints: fade out once you set off
    if (startS === null) startS = s;
    if (!driving && (Math.abs(speed) > 1 || Math.abs(s - startS) > 4)) driving = true;
    el.keys.classList.toggle('gone', driving);
    el['pad-keys'].classList.toggle('gone', driving);
  }

  function ready() {
    if (!failed) el.loader.classList.add('done');
  }

  function error(message) {
    failed = true;
    releaseAll();
    el.loader.classList.remove('done');
    el.loader.classList.add('failed');
    el.loader.setAttribute('role', 'alert');
    setText(el['loader-title'], 'Could not load the scene');
    setText(el['loader-text'], message || 'Please use a browser that supports WebGL 2 and try again');
    el.reload.hidden = false;
  }

  return { update, ready, error };
}
