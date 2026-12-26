// Gamepad reading: supports the standard mapping, plus one unmapped SHANWAN USB pad. poll() once per rendered frame for analog values and newly pressed buttons; it never drives the game itself.
// Controls already held or pushed on connect, pad swap or return to the tab are ignored until released once.
const STICK_DEADZONE = 0.15, LOOK_DEADZONE = 0.18, TRIGGER_DEADZONE = 0.05;
const STEER_CURVE = 1.6; // >1: finer control around the middle of the stick; full push is still full lock
const A = 0, LT = 6, RT = 7, UP = 12, DOWN = 13, LEFT = 14, RIGHT = 15;

// SHANWAN USB (2563:0575) raw layout to standard indices: the array index is the standard index, the value is the raw button.
// Physical bottom ×=2, right ○=1, left □=3, top △=0; L1/R1 are digital and merge into L2/R2; Start=8, Select=9;
// Raw 12 is Guide, not D-pad up, so it is unused.
const SHANWAN_KEYS = [[2], [1], [3], [0], [], [], [4, 6], [5, 7], [9], [8], [], []];

const axis = (v) => Math.max(-1, Math.min(1, v || 0));
// Remove the dead zone, then remap to 0..1
const past = (v, zone) => (v > zone ? (Math.min(v, 1) - zone) / (1 - zone) : 0);

export function padTypeOf(id) {
  if (/xbox|xinput|045e/i.test(id)) return 'xbox';
  if (/054c|sony|playstation|dualsense|dualshock|\bps[345]\b/i.test(id)) return 'ps';
  return 'generic';
}

const isShanwan = (p) => !p.mapping && /PS3\/PC Gamepad|2563.*0575/i.test(p.id);

const usable = (p) => !!p && p.connected !== false && (p.mapping === 'standard' || isShanwan(p))
  && p.buttons?.length > 0 && p.axes?.length >= 2;

// Raw hat value = 2n/7-1 (n=0..7, clockwise from the top). The initial 0 and the released value >1 are both neutral,
// so test the raw value instead of clamping to [-1, 1] first. Returns [up, down, left, right].
function hatDirections(v) {
  const n = Math.round((v + 1) * 3.5);
  const on = n >= 0 && n <= 7 && Math.abs(v - (2 * n / 7 - 1)) < 0.1;
  return [n === 7 || n <= 1, n >= 3 && n <= 5, n >= 5, n >= 1 && n <= 3].map((d) => on && d);
}

// Convert to standard buttons and [left X, left Y, right X, right Y]
function shanwanLayout({ buttons, axes }) {
  const held = (i) => !!(buttons[i]?.pressed || buttons[i]?.value > 0.5);
  const down = [...SHANWAN_KEYS.map((raw) => raw.some(held)), ...hatDirections(axes[9])];
  return {
    buttons: down.map((pressed) => ({ pressed, value: +pressed })),
    axes: [axes[0], axes[1], axes[2], axes[axes.length >= 6 ? 5 : 3]], // right Y is Rz
  };
}

function listPads() {
  try {
    return Array.from(navigator.getGamepads?.() ?? []).filter(usable);
  } catch {
    return []; // treat as no gamepad when disabled, e.g. by a permissions policy
  }
}

export function createGamepad() {
  let current = null, frame = null;
  let fresh = true, away = false, engaged = false;
  let blocked = new Set(), previous = new Set(); // holds button indices, or the sticks 'move' / 'drive' / 'look'

  window.addEventListener('blur', () => { away = true; fresh = true; });
  window.addEventListener('focus', () => { away = false; });
  document.addEventListener('visibilitychange', () => { fresh = true; });

  function poll() {
    const pads = listPads();
    let pad = current && pads.find((p) => p.index === current.index && p.id === current.id);
    let lost = false;
    if (!pad) {
      lost = engaged; // the pad in use is gone
      pad = pads[0];
      current = pad ? { index: pad.index, id: pad.id, type: isShanwan(pad) ? 'shanwan' : padTypeOf(pad.id) } : null;
      engaged = false;
      fresh = true;
    }
    frame = {
      connected: !!pad, type: current?.type ?? 'generic', lost,
      steer: 0, gas: 0, brake: 0, hand: false, lookX: 0, lookY: 0, pressed: new Set(),
    };
    if (!pad || away || document.hidden) {
      fresh = true;
      return frame;
    }

    const shanwan = current.type === 'shanwan';
    const { buttons, axes } = shanwan ? shanwanLayout(pad) : pad;
    const values = Array.from(buttons, (b) => b?.value || (b?.pressed ? 1 : 0));
    const lx = axis(axes[0]), rx = axis(axes[2]), ry = axis(axes[3]);
    const ly = shanwan ? axis(axes[1]) : 0; // SHANWAN only: left stick forward is throttle, back is brake
    const push = Math.hypot(rx, ry);
    const active = new Set();
    values.forEach((v, i) => {
      if (i === LT || i === RT ? v > TRIGGER_DEADZONE : buttons[i]?.pressed || v > 0.5) active.add(i);
    });
    if (Math.abs(lx) > STICK_DEADZONE) active.add('move');
    if (Math.abs(ly) > STICK_DEADZONE) active.add('drive');
    if (push > LOOK_DEADZONE) active.add('look');

    if (fresh) {
      fresh = false;
      blocked = new Set(active);
    } else {
      for (const key of blocked) if (!active.has(key)) blocked.delete(key);
    }
    const live = (key) => active.has(key) && !blocked.has(key);
    for (const key of active) {
      if (!live(key)) continue;
      engaged = true;
      if (typeof key === 'number' && !previous.has(key)) frame.pressed.add(key);
    }
    previous = active;

    const trigger = (i) => (live(i) ? past(values[i], TRIGGER_DEADZONE) : 0);
    const dpad = (live(RIGHT) ? 1 : 0) - (live(LEFT) ? 1 : 0);
    frame.steer = dpad || (live('move') ? Math.sign(lx) * past(Math.abs(lx), STICK_DEADZONE) ** STEER_CURVE : 0);
    const stickY = live('drive') ? Math.sign(ly) * past(Math.abs(ly), STICK_DEADZONE) : 0; // negative means pushed forward
    frame.gas = live(UP) ? 1 : Math.max(trigger(RT), -stickY);
    frame.brake = live(DOWN) ? 1 : Math.max(trigger(LT), stickY);
    frame.hand = live(A);
    if (live('look')) {
      const k = past(push, LOOK_DEADZONE) / push; // radial dead zone
      frame.lookX = rx * k;
      frame.lookY = ry * k;
    }
    return frame;
  }

  return {
    poll,
    /** The A button was used in a menu: do not treat it as handbrake until released. */
    consumeA() {
      blocked.add(A);
      if (frame) frame.hand = false;
    },
    /** Once the player switches to keyboard or touch, a pad disconnect no longer pauses the game. */
    disengage() { engaged = false; },
  };
}
